using System.IO;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;

namespace AiAgent.Backend.Tests.Chat;

public class ChatHistoryPagingTests
{
    [Fact]
    public async Task PagesStayOrderedAndScopedAcrossGapsAndConcurrentAppends()
    {
        var root = Directory.CreateTempSubdirectory("session-pages-");
        try
        {
            using var db = new SqlSugarScope(new ConnectionConfig {
                DbType = DbType.Sqlite, ConnectionString = $"Data Source={Path.Combine(root.FullName, "chat.db")};Pooling=False",
                IsAutoCloseConnection = true, InitKeyType = InitKeyType.Attribute,
                ConfigureExternalServices = new() { EntityService = (_, column) => {
                    if (column.DataType == "nvarchar(max)") column.DataType = "text";
                    if (column.IsIdentity) column.DataType = "INTEGER";
                } }
            });
            db.CodeFirst.InitTables(typeof(AiChatSession), typeof(AiChatMessage));
            var service = new ChatSessionService(db, null!, null!, null!, null!, null!, NullLogger<ChatSessionService>.Instance);
            var user = new AuthenticatedUser("a","a");
            var other = new AuthenticatedUser("b","b");
            db.Insertable(new AiChatSession { Id = "h", UserId = user.Id }).ExecuteCommand();
            db.Insertable(new AiChatSession { Id = "empty", UserId = user.Id }).ExecuteCommand();
            var empty = await service.GetAsync(user, "empty", default, limit:50);
            Assert.Empty(empty!.Messages);
            Assert.Null(empty.PreviousMessageId);
            var records = Enumerable.Range(1,123).SelectMany(n => new[] {
                new AiChatMessage { SessionId = "h", Role = n%2 == 1 ? "user" : "assistant", Content = n+"内容"+new string('字',300), MetadataJson = "{\"model\":\"test\"}" },
                new AiChatMessage { SessionId = "other", Role = "user", Content = "hidden" }
            }).ToArray();
            db.Insertable(records).ExecuteCommand();
            var all = (await service.GetAsync(user, "h", default))!.Messages;
            var page = (await service.GetAsync(user, "h", default, limit:1000))!;
            Assert.Equal(123, page.MessageCount);
            Assert.Equal(all.TakeLast(50).Select(m=>m.Id), page.Messages.Select(m=>m.Id));
            Assert.Equal(all[72].Id, page.PreviousMessageId);
            db.Insertable(new AiChatMessage { SessionId="h", Role="assistant", Content="new" }).ExecuteCommand();
            var next = (await service.GetAsync(user, "h", default, beforeMessageId:page.Messages[0].Id))!;
            var oldest = (await service.GetAsync(user, "h", default, beforeMessageId:next.Messages[0].Id))!;
            Assert.Null(oldest.PreviousMessageId);
            Assert.Equal(all.Select(m=>m.Id), oldest.Messages.Concat(next.Messages).Concat(page.Messages).Select(m=>m.Id));
            var around = (await service.GetAsync(user, "h", default, fromMessageId:all[14].Id))!;
            Assert.Equal(all[13].Id, around.PreviousMessageId);
            Assert.Equal(all.Skip(14).Take(50).Select(m=>m.Id), around.Messages.Select(m=>m.Id));
            var incremental = (await service.GetAsync(user,"h", default, all[^1].Id))!;
            Assert.Equal(all[^1].Id, incremental.MessagesAfterId);
            Assert.Equal("new", Assert.Single(incremental.Messages).Content);
            var questions = await service.QuestionsAsync(user,"h",page.Messages[0].Id,default);
            Assert.Equal(37, questions!.Count);
            Assert.All(questions, q => Assert.Equal(all.Single(m=>m.Id==q.Id).Content[..120],q.Preview));
            Assert.Null(await service.GetAsync(other,"h",default,limit:50));
            Assert.Null(await service.QuestionsAsync(other,"h",long.MaxValue,default));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => service.GetAsync(user, "h", new CancellationToken(true), limit:50));
        }
        finally { root.Delete(true); }
    }
}
