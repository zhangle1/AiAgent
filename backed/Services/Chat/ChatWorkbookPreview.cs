using System.Globalization;
using System.Text;
using ExcelDataReader;

namespace AiAgent.Backend.Services.Chat;

internal static class ChatWorkbookPreview
{
    // Limit concurrent workbook readers, independently of uploads and chat execution.
    private static readonly SemaphoreSlim Slots = new(2, 2);
    internal const int PageRows = 100;
    internal const int PageColumns = 32;

    internal static async Task<object> ReadAsync(string path, int sheet, int row, int column, CancellationToken token)
    {
        await Slots.WaitAsync(token);
        try
        {
            token.ThrowIfCancellationRequested();
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
            using var stream = File.OpenRead(path);
            using var reader = ExcelReaderFactory.CreateReader(stream);
            var sheets = new List<string>();
            var rows = new List<string[]>();
            var rowCount = 0;
            var columnCount = 0;
            var clipped = false;
            do
            {
                token.ThrowIfCancellationRequested();
                if (sheets.Count >= 2000) throw new InvalidDataException();
                var index = sheets.Count;
                sheets.Add(reader.Name ?? $"Sheet {index + 1}");
                if (index != sheet) continue;
                rowCount = reader.RowCount;
                columnCount = reader.FieldCount;
                if (rowCount > 1_048_576 || columnCount > 16_384) throw new InvalidDataException();
                var width = Math.Clamp(columnCount - column, 0, PageColumns);
                while (rows.Count < PageRows && reader.Read())
                {
                    token.ThrowIfCancellationRequested();
                    if (reader.Depth < row) continue;
                    var cells = new string[width];
                    for (int i = 0; i < width; i++)
                    {
                        var value = reader.GetValue(column + i);
                        var text = value switch
                        {
                            DateTime d => d.ToString(d.TimeOfDay == TimeSpan.Zero ? "yyyy-MM-dd" : "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
                            bool b => b ? "TRUE" : "FALSE",
                            _ => Convert.ToString(value, CultureInfo.InvariantCulture) ?? ""
                        };
                        if (text.Length > 512) { text = text[..512] + "…"; clipped = true; }
                        cells[i] = text;
                    }
                    rows.Add(cells);
                }
            } while (reader.NextResult());
            if (sheet >= sheets.Count) throw new InvalidDataException();
            return new { sheets, sheet, row, column, rowCount, columnCount, rows, clipped, pageRows = PageRows, pageColumns = PageColumns };
        }
        finally { Slots.Release(); }
    }
}
