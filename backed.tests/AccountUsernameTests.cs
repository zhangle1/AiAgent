using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using Microsoft.Extensions.Configuration;
using SqlSugar;

namespace AiAgent.Backend.Tests;

public sealed class AccountUsernameTests
{
    [Theory]
    [InlineData("张三")]
    [InlineData("ab")]
    [InlineData("12")]
    [InlineData("a张")]
    [InlineData("  xy  ")]
    [InlineData("0123456789012345678901234567890123456789012345678901234567891234")]
    public async Task AdminCanCreateAndLoginWithValidUsername(string username)
    {
        using var db = new SqlSugarScope(new ConnectionConfig {
            DbType = DbType.Sqlite, ConnectionString = "Data Source=:memory:",
            IsAutoCloseConnection = false, InitKeyType = InitKeyType.Attribute
        });
        db.CodeFirst.InitTables<AiUser, AiUserSession>();
        var auth = new AuthService(db, new ConfigurationBuilder().Build(), null!);
        var admin = new AdminService(db, auth);
        var (created, error) = await admin.CreateUserAsync(new("owner", "admin", "admin"),
            new() { Username = username, Password = "fixture-password" }, default);
        Assert.Null(error);
        Assert.Equal(username.Trim(), created?.Username);
        var (user, token) = await auth.LoginAsync(username.Trim(), "fixture-password", default);
        Assert.Equal(created!.Id, user?.Id);
        Assert.NotNull(token);
    }

    [Fact]
    public async Task RejectsOutOfRangeUsernameAfterTrimming()
    {
        var auth = new AuthService(null!, new ConfigurationBuilder().Build(), null!);
        foreach (var name in new[] { "  ", " 字 ", "a", new string('a', 65) })
        {
            var (user, error) = await auth.CreateUserAsync(name, "fixture-password", null, default);
            Assert.Null(user);
            Assert.Equal("账号长度须为 2–64 个字符。", error);
        }
    }
}
