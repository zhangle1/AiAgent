using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public static class LogReader
{
    static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
    static readonly TimeSpan Timeout = TimeSpan.FromMilliseconds(100);
    static Regex Pattern(string pattern) => new(pattern, RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout);
    static readonly Regex Stamp = Pattern(@"^\[?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:\d\d)?)\]?\s*(.*)$");
    static readonly Regex Statement = Pattern(@"\b(SELECT|INSERT|UPDATE|DELETE|MERGE|EXECUTE|EXEC|WITH|BEGIN|CALL|ALTER|CREATE|DROP|DECLARE|TRUNCATE)\b[\s\S]*");
    static readonly Regex Cost = Pattern(@"(?:duration(?:ms)?|elapsed(?:ms)?|耗时)\s*[:=]\s*(\d+)\s*(ms|s|毫秒|秒)?\b");
    static readonly Regex Identifier = Pattern(@"\A[a-z0-9._-]{1,64}\z");
    public static bool ValidHost(HostSample h) =>
        h.At > 0 && h.At <= Sampler.Now + 15 && h.Interval is > 0 and <= 300 && h.Cpu is >= 0 and <= 100 &&
        h.AvailableGb >= 0 && h.DiskMs is not < 0 && h.TotalGb is not < 0 &&
        h.HostId != Demo.Target.HostId && Identifier.IsMatch(h.HostId ?? "") &&
        h.Processes is { Length: <= 100 } && h.Networks is { Length: <= 128 } &&
        h.Processes.All(p => p != null && p.Name is { Length: > 0 and <= 256 } && p.Cpu >= 0 && p.MemoryMb >= 0
            && p.StartedAt is not < 0 && !(p.StartedAt > h.At + 15) && p.ReadBytes is not < 0 && p.WrittenBytes is not < 0) &&
        h.Networks.All(n => n != null && n.Name is { Length: > 0 and <= 256 } && n.Tx >= 0 && n.Rx >= 0);

    static long Timestamp(string s)
    {
        if (long.TryParse(s, out var number)) return number > 10_000_000_000 ? number / 1000 : number;
        if (!Regex.IsMatch(s, @"(Z|[+-]\d\d:\d\d)$", RegexOptions.IgnoreCase)) s += "+08:00";
        return DateTimeOffset.Parse(s.Replace(',', '.'), CultureInfo.InvariantCulture).ToUnixTimeSeconds();
    }
    static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)))[..16];

    public static async Task<LogBatch> Parse(Stream body, string source, string kind, CancellationToken ct)
    {
        if (!Identifier.IsMatch(source ?? "") || kind is not ("database" or "client" or "host"))
            throw new InvalidDataException("请填写来源标识，使用字母、数字、点、下划线或连字符。");
        using var reader = new StreamReader(body, new UTF8Encoding(false, true));
        var batch = new LogBatch([], []);
        int lineNo = 0;
        while (await reader.ReadLineAsync(ct) is string line)
        {
            lineNo++;
            if (lineNo > 5000 || line.Length > 65536) throw new InvalidDataException("单文件最多 5000 行，每行最多 65536 个字符。");
            if (string.IsNullOrWhiteSpace(line)) continue;
            try
            {
                if (kind == "host")
                {
                    using var doc = JsonDocument.Parse(line);
                    var root = doc.RootElement;
                    foreach (var name in new[] { "at", "interval", "cpu", "availableGb", "processes", "networks" })
                        if (!root.TryGetProperty(name, out _)) throw new FormatException();
                    var sample = root.Deserialize<HostSample>(Web) ?? throw new FormatException();
                    if (!ValidHost(sample) || sample.HostId != source) throw new FormatException();
                    batch.Hosts.Add(sample);
                    continue;
                }
                long at;
                string message, level = "", sql = "", wait = "";
                int? duration = null, sid = null, blocker = null;
                if (line.TrimStart().StartsWith('{'))
                {
                    using var doc = JsonDocument.Parse(line);
                    string Field(string key) => doc.RootElement.TryGetProperty(key, out var v) ? v.ToString() : "";
                    int? Number(string key) => Field(key) == "" ? null : int.Parse(Field(key), CultureInfo.InvariantCulture);
                    at = Timestamp(Field("at") != "" ? Field("at") : Field("timestamp"));
                    message = Field("message"); level = Field("level"); sql = Field("sql");
                    duration = Number("durationMs"); sid = Number("sid"); blocker = Number("blocker"); wait = Field("wait");
                }
                else
                {
                    var m = Stamp.Match(line);
                    if (!m.Success) throw new FormatException();
                    at = Timestamp(m.Groups[1].Value); message = m.Groups[2].Value;
                    level = message.TrimStart('[').Split(' ', ']', ':')[0];
                }
                if (at < Sampler.Now - 90 * 86400 || at > Sampler.Now + 15 || (message == "" && sql == "") || duration < 0) throw new FormatException();
                if (sql == "" && kind == "database") sql = Statement.Match(message).Value;
                var cost = Cost.Match(message);
                if (duration == null && cost.Success) duration = checked(int.Parse(cost.Groups[1].Value) * (cost.Groups[2].Value.ToLowerInvariant() is "s" or "秒" ? 1000 : 1));
                level = level.ToUpperInvariant() switch { "ERROR" or "FATAL" => "ERROR", "WARN" or "WARNING" => "WARN", _ => "INFO" };
                if (!Regex.IsMatch(wait, @"\A[\w _.:-]{0,96}\z")) wait = "";
                batch.Logs.Add(new(at, kind + "/" + source, level, message == "" ? sql : message,
                    duration, sql == "" ? null : Hash(sql), sid, wait, blocker, sql == "" ? null : sql, line));
            }
            catch (Exception ex) when (ex is FormatException or InvalidOperationException or JsonException or OverflowException or RegexMatchTimeoutException)
            { throw new InvalidDataException($"第 {lineNo} 行格式错误，请检查采样时间、字段和来源标识。未写入任何记录。"); }
        }
        if (batch.Logs.Count + batch.Hosts.Count == 0) throw new InvalidDataException("文件为空。");
        return batch;
    }
}
