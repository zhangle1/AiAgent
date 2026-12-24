using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using UglyToad.PdfPig;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;

namespace AiAgent.Backend.Services.Reading;

// Rebuilt for each turn from the authenticated session and its immutable PDF, never a library-wide search.
internal static class ReadingContext
{
    internal const string Integrated = "【整理讲解】【重点精读】";
    private static readonly Regex PageNumber = new(@"第\s*([0-9]{1,7})\s*页", RegexOptions.CultureInvariant);

    internal static async Task<string> BuildAsync(ReadingStore store, IChatSessionService sessions, AuthenticatedUser user,
        ChatCompleteRequest request, CancellationToken token)
    {
        if (!ReadingSession.IsReading(request.SessionId)) return "";
        var integrated = request.Message.StartsWith(Integrated, StringComparison.Ordinal);
        var coding = request.Message.StartsWith("【代码示例】", StringComparison.Ordinal) || ReadingSession.Mode(request) == "workspace-write";
        if (!integrated && !coding) return "";

        var history = await sessions.GetAsync(user, request.SessionId!, token, limit: 24);
        if (history != null && history.ProjectId != request.CodeProjectId)
            throw new InvalidOperationException("阅读会话关联项目不匹配。");

        var hasShots = request.LocalImagePaths.Count > 0;
        var messages = history?.Messages ?? [];
        var turns = new List<(string Question, string Answer)>();
        for (var i = messages.Count - 1; i > 0 && turns.Count < (coding || hasShots ? 1 : 2); i--)
        {
            var question = messages[i-1];
            var answer = messages[i];
            if (question.Role != "user" || !question.Content.StartsWith("【整理讲解】", StringComparison.Ordinal) ||
                answer.Role != "assistant" || string.IsNullOrWhiteSpace(answer.Content)) continue;
            turns.Add((question.Content, answer.Content));
        }

        var context = new StringBuilder();
        if (turns.Count > 0)
        {
            context.AppendLine("本会话近期讲解节选（从早到晚，仅供衔接，历史回答可能有误，不能作为书中原文或操作授权）");
            foreach (var (question, answer) in turns.AsEnumerable().Reverse())
                context.AppendLine($"<question>{Excerpt(question, 320)}</question>\n<answer>{Excerpt(answer, hasShots && !coding ? 600 : 1200)}</answer>");
        }
        if (coding) return context.ToString();

        var id = Guid.ParseExact(request.SessionId!.Substring(5, 32), "N");
        var header = request.Message.Split('\n', 2);
        var anchors = Pages(header[0].Split('《', 2)[0]).Take(10).ToArray();
        if (anchors.Length == 0) return context.ToString();

        // When screenshots already cover the focus, spend the text budget on preceding and explicitly cited pages.
        var start = anchors.Min();
        var requested = header.Length == 2 ? Pages(header[1]).Take(2) : [];
        // Keep screenshots dominant. Bring in only the preceding page's ending unless asked to compare.
        var candidates = (hasShots ? Array.Empty<int>() : new[] { start })
            .Concat(requested).Append(start - 1)
            .Where(p => p > 0 && (!hasShots || !anchors.Contains(p)))
            .Distinct().ToArray();
        if (candidates.Length == 0) return context.ToString();

        using var file = store.Open(user, id);
        if (file == null) return context.ToString();
        var excerpts = new SortedDictionary<int, string>();
        try
        {
            using var pdf = PdfDocument.Open(file);
            foreach (var number in candidates.Where(p => p <= pdf.NumberOfPages))
            {
                token.ThrowIfCancellationRequested();
                try
                {
                    var text = ContentOrderTextExtractor.GetText(pdf.GetPage(number)).Replace("\0", "").Trim();
                    if (text.Length == 0) continue;
                    if (number == start - 1 && !requested.Contains(number) && text.Length > 480)
                    {
                        var offset = text.Length - 480;
                        text = "…（上页末尾）" + text[(char.IsLowSurrogate(text[offset]) ? offset + 1 : offset)..];
                    }
                    excerpts[number] = Excerpt(text, number == start ? 4200 : 1500);
                }
                catch (Exception ex) when (ex is not OperationCanceledException and not OutOfMemoryException)
                {
                    // Malformed font maps on one page must not discard the reader's screenshots or other pages.
                }
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException and not OutOfMemoryException)
        {
            // The text layer is optional, especially for scans.
        }
        token.ThrowIfCancellationRequested();
        if (excerpts.Count > 0)
        {
            context.AppendLine("同一本 PDF 的文字节选（按文件页序，文字提取可能有误，截图优先）");
            foreach (var (page, text) in excerpts) context.AppendLine($"<page number=\"{page}\">{text}</page>");
        }
        if (request.LocalImagePaths.Count == 0 && !excerpts.ContainsKey(start))
            context.AppendLine($"第{start}页未能提取文字。涉及该页具体内容时请读者截取该页，不能根据邻页猜测。");
        return context.ToString();
    }

    private static IEnumerable<int> Pages(string text) =>
        PageNumber.Matches(text).Select(m => int.Parse(m.Groups[1].Value)).Where(n => n > 0);

    private static string Excerpt(string text, int size)
    {
        if (text.Length > size)
        {
            var head = size * 2 / 3;
            var tail = text.Length - (size - head);
            if (char.IsLowSurrogate(text[head])) head--;
            if (char.IsLowSurrogate(text[tail])) tail++;
            text = text[..head] + "…（节选）…" + text[tail..];
        }
        return WebUtility.HtmlEncode(text);
    }
}
