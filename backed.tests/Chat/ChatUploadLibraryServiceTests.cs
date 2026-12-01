using System.IO;
using System.Text.Json;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace AiAgent.Backend.Tests.Chat;

public sealed class ChatUploadLibraryServiceTests
{
    [Fact]
    public async Task DrawingIsSavedBeforeSendingAndRemainsOneLibraryItemAfterSending()
    {
        var root = Path.Combine(Path.GetTempPath(), $"aiagent-drawings-{Guid.NewGuid():N}");
        try
        {
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ChatAttachments:RootPath"] = root }).Build();
            var owner = new AuthenticatedUser("alice", "alice", "user");
            var other = new AuthenticatedUser("bob", "bob", "user");
            var library = new ChatUploadLibraryService(configuration);
            var images = new ChatImageAttachmentService(configuration, NullLogger<ChatImageAttachmentService>.Instance);
            var bytes = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==");
            using var input = new MemoryStream(bytes);
            var drawing = await images.SaveDrawingAsync(owner, new FormFile(input, 0, bytes.Length, "file", "架构草图.png"), default);
            var saved = Assert.Single(await library.ListAsync(owner, owner.Id, null, "image", null, 200, default));
            Assert.Equal(drawing.Id, saved.Id);
            Assert.Null(saved.SessionId);
            var content = await library.OpenAsync(owner, owner.Id, drawing.Id, default);
            Assert.NotNull(content);
            Assert.Equal(bytes, File.ReadAllBytes(content.Path));
            Assert.Empty(await library.ListAsync(other, other.Id, null, null, null, 200, default));
            Assert.Null(await library.OpenAsync(other, other.Id, drawing.Id, default));

            images = new ChatImageAttachmentService(configuration, NullLogger<ChatImageAttachmentService>.Instance);
            Assert.NotNull(await images.OpenTemporaryImageAsync(owner, drawing.Id, default));
            Assert.Null(await images.OpenTemporaryImageAsync(other, drawing.Id, default));
            Assert.False(await images.DeleteAsync(owner, drawing.Id, default));
            Assert.Null(await images.OpenPersistedImageAsync(owner, "session-one", drawing.Id, default));
            await Assert.ThrowsAsync<InvalidOperationException>(() => images.ResolveLocalAttachmentsAsync(other, null, [drawing.Id], default));
            await images.PersistForSessionAsync(owner, "session-one", [drawing.Id], default);
            await images.PersistForSessionAsync(owner, "session-one", [drawing.Id], default);
            Assert.NotNull(await images.OpenPersistedImageAsync(owner, "session-one", drawing.Id, default));
            Assert.Null(await images.OpenPersistedImageAsync(owner, "session-two", drawing.Id, default));
            Assert.Null(await images.OpenPersistedImageAsync(other, "session-one", drawing.Id, default));
            Assert.Single(await library.ListAsync(owner, owner.Id, null, "image", null, 200, default));
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }

    [Theory]
    [InlineData("user")]
    [InlineData("admin")]
    public async Task PersonalLibraryUsesExplicitOwnerForListAndDownload(string role)
    {
        var root = Path.Combine(Path.GetTempPath(), $"aiagent-library-{Guid.NewGuid():N}");
        try
        {
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ChatAttachments:RootPath"] = root }).Build();
            var service = new ChatUploadLibraryService(configuration);
            foreach (var owner in new[] { "alice", "bob" })
            {
                var directory = Path.Combine(root, "files", owner, "session");
                Directory.CreateDirectory(directory);
                File.WriteAllText(Path.Combine(directory, "report.txt"), owner);
                File.WriteAllText(Path.Combine(directory, $"{owner}.json"), JsonSerializer.Serialize(new { UserId = owner, SessionId = "session", StoredFileName = "report.txt", FileName = "report.txt" }));
            }
            var user = new AuthenticatedUser("alice", "alice", role);
            var items = await service.ListAsync(user, user.Id, null, null, null, 200, default);
            Assert.Equal("alice", Assert.Single(items).UploaderId);
            Assert.Null(await service.OpenAsync(user, user.Id, "bob", default));
            var own = await service.OpenAsync(user, user.Id, "alice", default);
            Assert.NotNull(own);
            Assert.Equal("alice", File.ReadAllText(own.Path));
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }
}
