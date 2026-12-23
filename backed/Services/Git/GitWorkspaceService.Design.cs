using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using AiAgent.Backend.Dtos.ImageStudio;
using Microsoft.AspNetCore.DataProtection;

namespace AiAgent.Backend.Services.Git;

public sealed partial class GitWorkspaceService
{
    private sealed record Approval(string Owner, string Key, string Origin, string Target, string Base, string Commit, DateTime Expires);
    private const int BlobLimit = 32 * 1024 * 1024;

    // The source checkout and its index may contain somebody else's work. Build a tree directly
    // from the reviewed commit, using an independent index. No checkout, hooks or wildcard add.
    public Task<object> DesignAsync(string key, string root, string owner, string author, string operation, DesignRequest request,
        IDataProtector tickets, CancellationToken ct, GitWorkspaceCredential? credential = null)
        => RunExclusiveAsync<object>(key, async () =>
        {
            async Task<string> Git(string[] args, string? index = null)
            {
                var r = await RunGitAsync(root, args, ct, isolatedIndex: index);
                if (r.ExitCode != 0) throw new InvalidOperationException("Git 操作失败，请检查代码库、分支或凭据。");
                return r.Output;
            }
            async Task<string> Branch(string? name)
            {
                if (string.IsNullOrWhiteSpace(name) || name.Length > 160 || name.StartsWith('-') || name.Contains("@{") || name == "HEAD")
                    throw new InvalidOperationException("请选择有效分支。");
                await Git(["check-ref-format", "refs/heads/" + name]);
                return name;
            }
            async Task<string> Origin()
            {
                var remote = await Git(["remote", "get-url", "--push", "--all", "origin"]);
                if (remote.Contains('\n') || remote != await Git(["remote", "get-url", "origin"]))
                    throw new InvalidOperationException("请确认 origin 的读取与推送目标一致。");
                return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(remote)));
            }
            async Task<string?> RemoteHead(string name)
            {
                var result = await Git(["ls-remote", "--refs", "origin", "refs/heads/" + name]);
                return result.Length == 0 ? null : result.Split('\t')[0];
            }
            if (operation == "push")
            {
                Approval? a;
                try { a = JsonSerializer.Deserialize<Approval>(tickets.Unprotect(request.Ticket ?? "")); }
                catch (CryptographicException) { throw new InvalidOperationException("提交凭证无效，请重新确认。"); }
                if (a == null || a.Owner != owner || a.Key != key || a.Target != request.Target || a.Expires < DateTime.UtcNow || a.Origin != await Origin())
                    throw new InvalidOperationException("提交身份、仓库或分支已改变，或凭证过期。");
                var remote = await RemoteHead(a.Target);
                if (remote != a.Commit)
                {
                    if (remote != null && remote != a.Base) throw new InvalidOperationException("目标分支已变化，请先更新或另存分支。");
                    if (await Git(["rev-parse", a.Commit + "^"]) != a.Base) throw new InvalidOperationException("提交基线无效。");
                    await Git(["-c", "push.followTags=false", "push", "origin", a.Commit + ":refs/heads/" + a.Target]);
                    if (await RemoteHead(a.Target) != a.Commit) throw new InvalidOperationException("尚未确认远端结果，可稍后重试。");
                }
                return new DesignCommit(a.Commit, a.Target, "", true);
            }
            if (operation == "watch")
            {
                var relative = DesignPath(request.Path, false);
                var path = Path.GetFullPath(root);
                foreach (var part in relative.Split('/'))
                {
                    path = Path.Combine(path,part);
                    if ((!File.Exists(path) && !Directory.Exists(path)) || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                        return new DesignBlob("", "", "");
                }
                var file = new FileInfo(path);
                var stamp = $"{file.LastWriteTimeUtc.Ticks}-{file.Length}";
                if (request.Stamp == stamp || !file.Exists || file.Length > BlobLimit) return new DesignBlob("",stamp,"");
                // A working copy preview must have a tracked regular file at the selected HEAD.
                if (await Git(["branch","--show-current"]) != request.Branch || await Git(["rev-parse","HEAD"]) != request.Head)
                    return new DesignBlob("", "", "");
                var sourceEntry = await Git(["--literal-pathspecs","ls-tree","-z","HEAD","--",relative]);
                if (!sourceEntry.StartsWith("100644 blob ",StringComparison.Ordinal) || !sourceEntry.EndsWith("\t"+relative+"\0",StringComparison.Ordinal))
                    return new DesignBlob("", "", "");
                var bytes = await File.ReadAllBytesAsync(path,ct);
                CheckDesignContent(relative,bytes);
                return new DesignBlob(Convert.ToBase64String(bytes), stamp, request.Head!);
            }
            var branch = await Branch(request.Branch);
            var tracking = "refs/remotes/origin/" + branch;
            if (operation == "refresh")
            {
                await Git(["fetch","--no-tags","--no-recurse-submodules","origin","refs/heads/"+branch+":"+tracking]);
            }
            var tracked = await RunGitAsync(root, ["rev-parse","--verify",tracking+"^{commit}"], ct);
            var head = tracked.ExitCode == 0 ? tracked.Output : await Git(["rev-parse","--verify","refs/heads/"+branch+"^{commit}"]);
            if (request.Head != null && request.Head != head) throw new InvalidOperationException("来源分支已更新，请重新加载后比较。");
            var directory = DesignPath(request.Directory, true);

            async Task<List<(string Mode,string Hash,string Name)>> Entries(string dir)
            {
                var raw = await Git(["ls-tree","-z",dir.Length == 0 ? head : head+":"+dir]);
                return raw.Split('\0', StringSplitOptions.RemoveEmptyEntries).Select(line =>
                {
                    var pair = line.Split('\t', 2);
                    var info = pair[0].Split(' ');
                    return (info[0],info[2],pair[1]);
                }).ToList();
            }
            if (operation is "tree" or "refresh")
            {
                var entries = (await Entries(directory)).Where(e => ValidComponent(e.Name) && !blockedDirectory(e.Name) &&
                     (e.Mode == "040000" || (e.Mode == "100644" && DesignFile(e.Name))))
                    .Select(e => new DesignEntry(e.Name, e.Mode == "040000", e.Hash)).ToList();
                return new DesignSnapshot(head, entries);
            }
            if (operation == "file")
            {
                var path = DesignPath(request.Path, false);
                var entry = (await Entries(ParentDirectory(path))).SingleOrDefault(e => e.Name == Leaf(path) && e.Mode == "100644");
                if (entry.Hash == null) throw new InvalidOperationException("该图片不在当前版本。");
                var size = int.Parse(await Git(["cat-file","-s",entry.Hash]));
                if (size > BlobLimit) throw new InvalidOperationException("图片或工程超过 32 MiB。");
                var info = new ProcessStartInfo("git") { WorkingDirectory = root, RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true };
                info.ArgumentList.Add("cat-file"); info.ArgumentList.Add("blob"); info.ArgumentList.Add(entry.Hash);
                using var process = Process.Start(info) ?? throw new InvalidOperationException("读取文件失败。");
                var data = new byte[size];
                await process.StandardOutput.BaseStream.ReadExactlyAsync(data,ct);
                await process.WaitForExitAsync(ct);
                if (process.ExitCode != 0) throw new InvalidOperationException("读取版本失败。");
                return new DesignBlob(Convert.ToBase64String(data), entry.Hash, head);
            }
            if (operation != "commit" || request.Head == null || request.Files is not { Length: > 0 and <= 64 } changes ||
                string.IsNullOrWhiteSpace(request.Message) || request.Message.Length > 500)
                throw new InvalidOperationException("请选择文件、基线并填写提交说明。");
            var target = await Branch(request.Target);
            var origin = await Origin();
            if (await RemoteHead(branch) != head) throw new InvalidOperationException("来源分支与远端不一致，请刷新分支后再提交。");
            var targetHead = await RemoteHead(target);
            if (targetHead != null && targetHead != head) throw new InvalidOperationException("请先打开目标分支的最新版本，或使用新分支。");
            var temp = Path.Combine(Path.GetTempPath(),"kunbuddy-design-"+Guid.NewGuid().ToString("N"));
            var index = temp+".index";
            try
            {
                await Git(["read-tree",head],index);
                var selected = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var change in changes)
                {
                    var path = DesignPath(change.Path,false);
                    if ((directory.Length>0 && !path.StartsWith(directory+"/",StringComparison.Ordinal)) || !selected.Add(path))
                        throw new InvalidOperationException("文件不在设计目录或路径重复。");
                    var parent = "";
                    var pieces = path.Split('/');
                    for(var i=0;i<pieces.Length;i++)
                    {
                        var entry = (await Entries(parent)).FirstOrDefault(e=>string.Equals(e.Name,pieces[i],StringComparison.OrdinalIgnoreCase));
                        if (entry.Name == null) break;
                        if (entry.Name != pieces[i] || entry.Mode != (i==pieces.Length-1?"100644":"040000"))
                            throw new InvalidOperationException("同名、符号链接或特殊文件不能覆盖。");
                        parent = parent.Length==0?pieces[i]:parent+"/"+pieces[i];
                    }
                    if (change.Content == null)
                    {
                        await Git(["update-index","--force-remove","--",path],index);
                        continue;
                    }
                    byte[] data;
                    try { data = Convert.FromBase64String(change.Content); }
                    catch (FormatException) { throw new InvalidOperationException("无效的设计文件数据。"); }
                    CheckDesignContent(path,data);
                    await File.WriteAllBytesAsync(temp,data,ct);
                    var blob = await Git(["hash-object","-w","--no-filters","--",temp]);
                    await Git(["update-index","--add","--cacheinfo","100644",blob,path],index);
                }
                var tree = await Git(["write-tree"],index);
                var paths = (await Git(["diff-tree","--no-renames","--name-only","-r","-z",head,tree])).Split('\0',StringSplitOptions.RemoveEmptyEntries);
                if (paths.Length == 0 || paths.Any(p=>!selected.Contains(p))) throw new InvalidOperationException("没有变更或提交包含未选文件。");
                var sha = await Git(["-c","user.name=KunBuddy","-c","user.email=design@kunbuddy.local","commit-tree",tree,"-p",head,"-m",GitCommitMessage.WithAuthor(request.Message,author)]);
                var ticket = tickets.Protect(JsonSerializer.Serialize(new Approval(owner,key,origin,target,head,sha,DateTime.UtcNow.AddHours(24))));
                return new DesignCommit(sha,target,ticket,false);
            }
            finally { File.Delete(temp); File.Delete(index); File.Delete(index+".lock"); }
        },ct,credential);

    private static string ParentDirectory(string path) => path.Contains('/') ? path[..path.LastIndexOf('/')] : "";
    private static bool blockedDirectory(string path) => path.Split('/').Any(p => p.ToLowerInvariant() is "node_modules" or "bin" or "obj" or "app_data");
    private static string Leaf(string path) => path[(path.LastIndexOf('/')+1)..];
    private static bool ValidComponent(string part) => part.Length is >0 and <= 120 && !part.StartsWith('.') &&
        !part.EndsWith('.') && !part.EndsWith(' ') && !Regex.IsMatch(part, @"[\\/:*?""<>|\p{Cc}]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase);
    private static bool DesignFile(string path) => Regex.IsMatch(path,@"\.(kbdesign\.json|png|jpe?g|webp|psd)$",RegexOptions.IgnoreCase);
    private static string DesignPath(string? path,bool folder)
    {
        if (folder && path == "") return "";
        if (string.IsNullOrWhiteSpace(path) || path.Length>512 || blockedDirectory(path) || !path.Split('/').All(ValidComponent) || !folder && !DesignFile(path))
            throw new InvalidOperationException("请选择有效的仓库相对路径和设计文件。");
        return path;
    }
    private static void CheckDesignContent(string path,byte[] data)
    {
        if(data.Length is 0 or > BlobLimit)throw new InvalidOperationException("每个文件限制为 32 MiB。");
        var valid = Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".json" => IsArtwork(data),
            ".png" => data.AsSpan().StartsWith(new byte[]{137,80,78,71,13,10,26,10}),
            ".jpg" or ".jpeg" => data.AsSpan().StartsWith(new byte[]{255,216,255}),
            ".webp" => data.AsSpan().StartsWith("RIFF"u8) && data.Length>=12 && data.AsSpan(8,4).SequenceEqual("WEBP"u8),
            ".psd" => data.AsSpan().StartsWith("8BPS"u8),
            _ => false
        };
        if(!valid)throw new InvalidOperationException("文件格式与扩展名不符。");
    }
    private static bool IsArtwork(byte[] data)
    {
        try
        {
            using var doc = JsonDocument.Parse(data);
            var a = doc.RootElement;
            return a.ValueKind == JsonValueKind.Object && a.TryGetProperty("version",out var v) && v.ValueKind==JsonValueKind.Number && v.TryGetInt32(out var n) && n==1 &&
                a.TryGetProperty("layers",out var layers) && layers.ValueKind==JsonValueKind.Array && layers.GetArrayLength()<=200;
        }
        catch(JsonException){return false;}
    }
}
