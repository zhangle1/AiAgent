using System.Security.Cryptography;
using System.Text;
using AiAgent.Backend.Services.CodeRepository;

namespace AiAgent.Backend.Services.Git;

public sealed partial class GitWorkspaceService
{
    public Task<GitCanvasDeliverySnapshot> CaptureCollaborationDeliveryAsync(string root, string source, string destination,
        string baseHead, string snapshot, string message, CancellationToken token) =>
        RunExclusiveAsync("canvas:" + root, async () =>
        {
            var (review, files) = await ReadCollaborationSnapshotAsync(root, baseHead, token);
            if (!review.IsValid || review.SnapshotSha256 != snapshot || files.Count == 0)
                throw new InvalidOperationException("隔离副本已偏离验收快照，或没有可交付的变更。");
            var remote = await CanvasRemoteAsync(source, token);
            if (Directory.Exists(destination)) throw new InvalidOperationException("交付副本编号已使用。");
            await CanvasGitOutput(Path.GetDirectoryName(destination)!,
                ["clone", "--no-local", "--no-checkout", "--no-tags", "--template=", "--", source, destination],
                "无法从登记仓库建立交付副本。", token);
            await CanvasGitOutput(destination, ["remote", "remove", "origin"], "无法初始化交付副本。", token);
            await CanvasGitOutput(destination, ["read-tree", baseHead], "登记仓库已无法读取验收基线。", token);

            foreach (var file in files)
                await StageCanvasFileAsync(root, destination, file, token);

            var staged = await CanvasGitOutput(destination, ["diff", "--cached", "--name-only", "--no-renames", "-z", baseHead],
                "无法核对交付文件。", token);
            if (!review.Files.ToHashSet(StringComparer.Ordinal).SetEquals(staged.Split('\0', StringSplitOptions.RemoveEmptyEntries)))
                throw new InvalidOperationException("交付文件与验收快照不一致。");
            await CanvasGitOutput(destination, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--check", baseHead],
                "交付文件未通过 Git 差异检查。", token);
            var tree = await CanvasGitOutput(destination, ["write-tree"], "无法保存交付快照。", token);
            var commit = await CanvasGitOutput(destination,
                ["-c", "user.name=AiAgent Canvas", "-c", "user.email=canvas@aiagent.local", "-c", "commit.gpgSign=false",
                    "commit-tree", tree, "-p", baseHead, "-m", message],
                "无法保存隔离交付提交。", token);
            await CanvasGitOutput(destination, ["update-ref", "refs/aiagent/canvas-delivery", commit], "无法固定交付提交。", token);
            return new GitCanvasDeliverySnapshot(commit, RemoteFingerprint(remote), review);
        }, token, credential: null);

    public Task<GitOperationResult> PushCollaborationDeliveryAsync(string root, string source, string remoteFingerprint,
        string branch, string commit, CancellationToken token, Func<string, GitWorkspaceCredential?> getCredential) =>
        RunExclusiveAsync("canvas-delivery:" + root, async () =>
        {
            if (!branch.StartsWith("canvas/", StringComparison.Ordinal) || !Guid.TryParseExact(branch["canvas/".Length..], "N", out _) ||
                commit.Length is not (40 or 64) || !commit.All(Uri.IsHexDigit))
                throw new InvalidOperationException("交付分支或提交编号无效。");
            if (!Directory.Exists(RepositoryMaintenanceBuildService.SafePath(root, ".git")))
                throw new InvalidOperationException("交付副本已不可用。");
            var pinned = await CanvasGitOutput(root, ["rev-parse", "--verify", "refs/aiagent/canvas-delivery"], "交付提交已不可用。", token);
            if (pinned != commit) throw new InvalidOperationException("交付提交与审批记录不一致。");
            var remote = await CanvasRemoteAsync(source, token);
            if (RemoteFingerprint(remote) != remoteFingerprint) throw new InvalidOperationException("登记仓库的推送地址已变化。");
            if (Uri.TryCreate(remote, UriKind.Absolute, out var remoteUri) && remoteUri.Scheme == Uri.UriSchemeHttps && remoteUri.IsDefaultPort)
            {
                var provider = remoteUri.Host switch { "github.com" => "github", "gitee.com" => "gitee", _ => null };
                if (provider != null) _credential.Value = getCredential(provider);
            }
            var reference = "refs/heads/" + branch;
            var expected = commit + "\t" + reference;
            var receiptArgs = new[] { "-c", "http.followRedirects=false", "ls-remote", "--refs", "--", remote, reference };
            var current = await CanvasGitOutput(root, receiptArgs, "无法读取远端交付分支。", token);
            if (current == expected) return new GitOperationResult { Ok = true, Action = "push", CommitSha = commit, Output = "已核对远端提交。" };
            if (current.Length != 0) throw new InvalidOperationException("目标交付分支已被其他提交占用。");
            await RunGitAsync(root, ["-c", "core.hooksPath=.git/aiagent-empty-hooks", "-c", "http.followRedirects=false",
                "push", "--no-follow-tags", "--recurse-submodules=no",
                "--force-with-lease=" + reference + ":", "--", remote, commit + ":" + reference], token);
            // The push response can be lost after the remote branch is created.
            var receipt = await CanvasGitOutput(root, receiptArgs, "无法核对推送结果。", token);
            return receipt == expected
                ? new GitOperationResult { Ok = true, Action = "push", CommitSha = commit, Output = "已核对远端提交。" }
                : new GitOperationResult { Ok = false, Action = "push", Output = "远端尚未确认此提交，请检查写权限后重试。" };
        }, token, credential: null);

    public Task<GitWorkspaceDiff> PreviewCanvasDeliveryFileAsync(string root, string baseHead, string commit, string file, CancellationToken token) =>
        RunExclusiveAsync("canvas-delivery:" + root, async () =>
        {
            if (!Directory.Exists(RepositoryMaintenanceBuildService.SafePath(root, ".git")))
                throw new InvalidOperationException("交付副本已不可用。");
            var pinned = await CanvasGitOutput(root, ["rev-parse", "--verify", "refs/aiagent/canvas-delivery"], "交付提交已不可用。", token);
            if (pinned != commit) throw new InvalidOperationException("交付提交与审批记录不一致。");
            var diff = await CanvasGitOutput(root, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
                "--no-color", "--no-renames", baseHead, commit, "--", file], "无法读取交付文件差异。", token);
            return CanvasFileDiff(diff);
        }, token, credential: null);

    private async Task StageCanvasFileAsync(string root, string destination, CanvasFile file, CancellationToken token)
    {
        if (file.ContentHash == null)
        {
            await CanvasGitOutput(destination, ["--literal-pathspecs", "update-index", "--force-remove", "--", file.Path],
                "无法暂存验收的删除项。", token);
            return;
        }
        var copy = Path.Combine(destination, ".git", "aiagent-canvas-file");
        try
        {
            File.Copy(RepositoryMaintenanceBuildService.SafePath(root, file.Path), copy, overwrite: false);
            await using (var content = File.OpenRead(copy))
                if (Convert.ToHexString(await SHA256.HashDataAsync(content, token)) != file.ContentHash)
                    throw new InvalidOperationException("复制验收文件时发现内容发生变化。");
            var existing = await CanvasGitOutput(destination, ["--literal-pathspecs", "ls-files", "--stage", "--", file.Path],
                "无法核对交付文件类型。", token);
            if (existing.StartsWith("160000 ", StringComparison.Ordinal)) throw new InvalidOperationException("交付文件包含子模块。");
            var mode = file.Mode ?? (existing.StartsWith("100755 ", StringComparison.Ordinal) ? "100755" : "100644");
            var blob = await CanvasGitOutput(destination, ["hash-object", "-w", "--no-filters", "--", copy],
                "无法保存验收文件。", token);
            await CanvasGitOutput(destination, ["update-index", "--add", "--cacheinfo", $"{mode},{blob},{file.Path}"],
                "无法暂存验收文件。", token);
        }
        finally { File.Delete(copy); }
    }

    private async Task<string> CanvasRemoteAsync(string source, CancellationToken token)
    {
        var address = await CanvasGitOutput(source, ["remote", "get-url", "--push", "--all", "origin"], "登记仓库缺少 origin 推送地址。", token);
        if (address.Length == 0 || address.Contains('\n') || address.Contains('\r') || address.Contains("::", StringComparison.Ordinal) ||
            (Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https" && uri.UserInfo.Length > 0))
            throw new InvalidOperationException("登记仓库需要一个可用且不含嵌入式凭据的 origin 推送地址。");
        return address.Contains(':') || Path.IsPathFullyQualified(address) ? address : Path.GetFullPath(address, source);
    }

    private static string RemoteFingerprint(string remote) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(remote)));

    private async Task<string> CanvasGitOutput(string root, string[] args, string failure, CancellationToken token)
    {
        var result = await RunGitAsync(root, args, token);
        if (result.ExitCode != 0) throw new InvalidOperationException(failure);
        return result.Output;
    }
}
