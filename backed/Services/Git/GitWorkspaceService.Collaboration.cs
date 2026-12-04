using System.Security.Cryptography;
using System.Text;
using AiAgent.Backend.Services.CodeRepository;

namespace AiAgent.Backend.Services.Git;

public sealed record GitCanvasDeliverySnapshot(string Commit, string RemoteFingerprint, GitDeliveryValidation Validation);

public sealed partial class GitWorkspaceService
{
    private sealed record CanvasFile(string Path, string? ContentHash, string? Mode);

    public Task<string> PrepareCollaborationAsync(string sourceRoot, string destination, CancellationToken token) =>
        RunExclusiveAsync("canvas:" + destination, async () =>
        {
            if (Directory.Exists(destination) || File.Exists(destination)) throw new InvalidOperationException("任务副本已经存在。");
            await RequireRepositoryAsync(sourceRoot, token);
            var parent = Path.GetDirectoryName(destination)!;
            var clone = await RunGitAsync(parent, ["clone", "--no-local", "--no-checkout", "--single-branch", "--no-tags", "--", sourceRoot, destination], token);
            if (clone.ExitCode != 0) throw new InvalidOperationException("无法从已登记仓库创建独立副本。");

            var head = await RunGitAsync(destination, ["rev-parse", "--verify", "HEAD"], token);
            var remote = await RunGitAsync(destination, ["remote", "remove", "origin"], token);
            var hooks = await RunGitAsync(destination, ["config", "--local", "core.hooksPath", ".git/aiagent-empty-hooks"], token);
            if (head.ExitCode != 0 || remote.ExitCode != 0 || hooks.ExitCode != 0) throw new InvalidOperationException("无法初始化独立副本。");
            var checkout = await RunGitAsync(destination, ["checkout", "--detach", head.Output], token);
            if (checkout.ExitCode != 0) throw new InvalidOperationException("无法检出任务基线。");
            return head.Output;
        }, token, credential: null);

    public Task<GitDeliveryValidation> InspectCollaborationAsync(string root, string baseHead, CancellationToken token) =>
        RunExclusiveAsync("canvas:" + root, () => InspectCollaborationCoreAsync(root, baseHead, token), token, credential: null);

    public Task<GitWorkspaceDiff> PreviewCollaborationFileAsync(string root, string baseHead, string snapshot, string file, CancellationToken token) =>
        RunExclusiveAsync("canvas:" + root, async () =>
        {
            var before = await InspectCollaborationCoreAsync(root, baseHead, token);
            if (before.SnapshotSha256 != snapshot || !before.Files.Contains(file, StringComparer.Ordinal))
                throw new InvalidOperationException("隔离副本已偏离记录的快照。");
            var change = (await GetLocalChangesAsync(root, token)).Single(item => item.Path == file);
            var diff = await ReadCollaborationFileDiffAsync(root, change, token);
            var after = await InspectCollaborationCoreAsync(root, baseHead, token);
            if (after.SnapshotSha256 != snapshot) throw new InvalidOperationException("读取时隔离副本发生变化。");
            return CanvasFileDiff(diff.Output);
        }, token, credential: null);

    public Task<GitWorkspaceDiff> PreviewCollaborationChangesAsync(string root, string baseHead, string snapshot, int maxCharacters,
        CancellationToken token) => RunExclusiveAsync("canvas:" + root, async () =>
        {
            const int maxFiles = 8;
            var before = await InspectCollaborationCoreAsync(root, baseHead, token);
            if (!before.IsValid || before.SnapshotSha256 != snapshot)
                throw new InvalidOperationException("隔离副本已偏离记录的快照。");

            var content = new StringBuilder();
            var changes = (await GetLocalChangesAsync(root, token)).ToDictionary(change => change.Path, StringComparer.Ordinal);
            var truncated = before.Files.Count > maxFiles;
            var fileCount = 0;
            foreach (var file in before.Files.Order(StringComparer.Ordinal).Take(maxFiles))
            {
                if (!changes.TryGetValue(file, out var change)) throw new InvalidOperationException("读取时隔离副本发生变化。");
                var diff = await ReadCollaborationFileDiffAsync(root, change, token, maxCharacters - content.Length);
                content.Append(diff.Output);
                fileCount++;
                if (!diff.IsTruncated && content.Length < maxCharacters) continue;
                truncated |= diff.IsTruncated || fileCount < before.Files.Count;
                break;
            }
            var after = await InspectCollaborationCoreAsync(root, baseHead, token);
            if (!after.IsValid || after.SnapshotSha256 != snapshot)
                throw new InvalidOperationException("读取时隔离副本发生变化。");
            return new GitWorkspaceDiff { FileCount = fileCount, IsTruncated = truncated, Content = content.ToString() };
        }, token, credential: null);

    private async Task<GitProcessResult> ReadCollaborationFileDiffAsync(string root, GitWorkspaceLocalChange change, CancellationToken token,
        int? outputLimit = null)
    {
        var untracked = change.Status == "??";
        var diff = await RunGitAsync(root, untracked
            ? ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-index", "--", "/dev/null", change.Path]
            : ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", "--", change.Path], token, outputLimit);
        if (diff.ExitCode != 0 && !(untracked && diff.ExitCode == 1)) throw new InvalidOperationException("无法读取文件差异。");
        return diff;
    }

    private static GitWorkspaceDiff CanvasFileDiff(string text)
    {
        const int maxCharacters = 120_000;
        return new GitWorkspaceDiff { FileCount = 1, IsTruncated = text.Length > maxCharacters, Content = text[..Math.Min(text.Length, maxCharacters)] };
    }

    private async Task<GitDeliveryValidation> InspectCollaborationCoreAsync(string root, string baseHead, CancellationToken token) =>
        (await ReadCollaborationSnapshotAsync(root, baseHead, token)).Validation;

    private async Task<(GitDeliveryValidation Validation, List<CanvasFile> Files)> ReadCollaborationSnapshotAsync(string root, string baseHead, CancellationToken token)
    {
        var gitDir = RepositoryMaintenanceBuildService.SafePath(root, ".git");
        if (!Directory.Exists(gitDir)) throw new InvalidOperationException("任务副本的 Git 元数据已失效。");
        var head = await RunGitAsync(root, ["rev-parse", "--verify", "HEAD"], token);
        var remotes = await RunGitAsync(root, ["remote"], token);
        if (head.ExitCode != 0 || head.Output != baseHead || remotes.ExitCode != 0 || remotes.Output.Length != 0)
            throw new InvalidOperationException("任务副本的基线或远程配置已变化。");

        var changes = await GetLocalChangesAsync(root, token);
        if (changes.Count >= 600) throw new InvalidOperationException("任务副本超出当前文件检查范围。");
        var fingerprint = new StringBuilder().AppendLine(baseHead);
        var files = new List<CanvasFile>();
        foreach (var change in changes.OrderBy(x => x.Path, StringComparer.Ordinal))
        {
            if (RepositoryMaintenanceBuildService.IsForbiddenChange(change.Path))
                throw new InvalidOperationException("检测到受保护文件变更，请在独立副本中核对。");
            var fullPath = RepositoryMaintenanceBuildService.SafePath(root, change.Path);
            fingerprint.Append(change.Status).Append('\t').AppendLine(change.Path);
            if (Directory.Exists(fullPath)) throw new InvalidOperationException("检测到嵌套仓库或目录变更，请在独立副本中核对。");
            if (!File.Exists(fullPath))
            {
                files.Add(new(change.Path, null, null));
                continue;
            }
            var mode = OperatingSystem.IsWindows() ? null : (File.GetUnixFileMode(fullPath) & UnixFileMode.UserExecute) != 0 ? "100755" : "100644";
            await using var file = File.OpenRead(fullPath);
            var hash = Convert.ToHexString(await SHA256.HashDataAsync(file, token));
            fingerprint.AppendLine(hash);
            if (mode != null) fingerprint.AppendLine(mode);
            files.Add(new(change.Path, hash, mode));
        }
        var diff = await RunGitAsync(root, ["diff", "--no-ext-diff", "--no-textconv", "--check", "HEAD"], token);
        return (new GitDeliveryValidation
        {
            SnapshotSha256 = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(fingerprint.ToString()))).ToLowerInvariant(),
            Files = changes.Select(change => change.Path).ToList(),
            Checks = [new("diff_check", diff.ExitCode == 0, diff.ExitCode == 0 ? "Git 差异检查通过。" : "Git 差异检查未通过。")]
        }, files);
    }
}
