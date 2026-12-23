using AiAgent.Backend.Entities.Auth;
using Microsoft.AspNetCore.Http;
using SqlSugar;
using System.Security.Cryptography;
using System.Text;

namespace AiAgent.Backend.Services.Auth;

public sealed record AuthenticatedUser(string Id, string Username, string Role = "user", bool CodeCommitGranted = false, string? Alias = null)
{
    public bool IsAdministrator => string.Equals(Role, "admin", StringComparison.OrdinalIgnoreCase);
    public bool IsCustomer => string.Equals(Role, "customer", StringComparison.OrdinalIgnoreCase);
    public bool CanCommitCode => IsAdministrator || (!IsCustomer && CodeCommitGranted);
}

public interface IAuthService
{
    Task<(bool Succeeded, string? Error)> RegisterAsync(string username, string password, CancellationToken cancellationToken);
    Task<(AiUser? User, string? Error)> CreateUserAsync(string username, string password, string? alias, CancellationToken cancellationToken);
    Task<(bool Succeeded, string? Error)> ResetPasswordAsync(string userId, string password, CancellationToken cancellationToken);
    Task<(bool Succeeded, string? Error)> ChangePasswordAsync(AuthenticatedUser user, string currentPassword, string newPassword, CancellationToken cancellationToken);
    Task<(AuthenticatedUser? User, string? Token)> LoginAsync(string username, string password, CancellationToken cancellationToken);
    Task<(AuthenticatedUser? User, string? Token)> LoginPluginAsync(string username, string password, CancellationToken cancellationToken);
    Task<(AuthenticatedUser? User, string? Token)> LoginKunBuddyAsync(string username, string password, CancellationToken cancellationToken);
    Task<AuthenticatedUser?> TryGetCurrentUserAsync(HttpContext context, CancellationToken cancellationToken);
    Task<AuthenticatedUser?> TryGetPluginUserAsync(HttpContext context, CancellationToken cancellationToken);
    Task<AuthenticatedUser?> TryGetKunBuddyUserAsync(HttpContext context, CancellationToken cancellationToken);
    Task LogoutAsync(HttpContext context, CancellationToken cancellationToken);
    Task EnsureInitialAdministratorAsync(CancellationToken cancellationToken);
}

public sealed class AuthService : IAuthService
{
    public const string CookieName = "aiagent_auth";
    private const string DefaultAdministratorUsername = "superadmin";
    private const string DefaultAdministratorPassword = "123456";
    private const int Iterations = 210_000;
    private static bool IsValidUsernameLength(string username) => username.Length is >= 2 and <= 64;
    private readonly ISqlSugarClient _db;
    private readonly IConfiguration _configuration;
    private readonly IHostEnvironment _environment;

    public AuthService(ISqlSugarClient db, IConfiguration configuration, IHostEnvironment environment) =>
        (_db, _configuration, _environment) = (db, configuration, environment);

    public Task<(bool Succeeded, string? Error)> RegisterAsync(string username, string password, CancellationToken cancellationToken)
        => Task.FromResult((false, (string?)"Public registration is disabled. Please ask an administrator to create an account."));

    public Task<(AiUser? User, string? Error)> CreateUserAsync(string username, string password, string? alias, CancellationToken cancellationToken)
    {
        username = username.Trim();
        alias = NormalizeAlias(alias);
        if (!IsValidUsernameLength(username)) return Task.FromResult<(AiUser?, string?)>((null, "账号长度须为 2–64 个字符。"));
        if (alias?.Length > 64) return Task.FromResult<(AiUser?, string?)>((null, "Alias must not exceed 64 characters."));
        if (password.Length < 6) return Task.FromResult<(AiUser?, string?)>((null, "Password must contain at least 6 characters."));
        if (_db.Queryable<AiUser>().Any(x => x.Username == username)) return Task.FromResult<(AiUser?, string?)>((null, "The username already exists."));

        var user = CreatePasswordAccount(username, password, alias, "user");
        _db.Insertable(user).ExecuteCommand();
        return Task.FromResult<(AiUser?, string?)>((user, null));
    }

    public Task<(bool Succeeded, string? Error)> ResetPasswordAsync(string userId, string password, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (string.IsNullOrWhiteSpace(userId)) return Task.FromResult((false, (string?)"The user does not exist."));
        if (password.Length < 6) return Task.FromResult((false, (string?)"Password must contain at least 6 characters."));
        var user = _db.Queryable<AiUser>().First(item => item.Id == userId);
        if (user == null) return Task.FromResult((false, (string?)"The user does not exist."));

        var salt = RandomNumberGenerator.GetBytes(16);
        var passwordSalt = Convert.ToBase64String(salt);
        var passwordHash = HashPassword(password, salt);
        var now = DateTime.UtcNow;
        _db.Updateable<AiUser>()
            .SetColumns(item => item.PasswordSalt == passwordSalt)
            .SetColumns(item => item.PasswordHash == passwordHash)
            .SetColumns(item => item.UpdatedAt == now)
            .Where(item => item.Id == user.Id)
            .ExecuteCommand();
        _db.Updateable<AiUserSession>().SetColumns(item => item.RevokedAt == now)
            .Where(item => item.UserId == user.Id && item.RevokedAt == null).ExecuteCommand();
        return Task.FromResult((true, (string?)null));
    }

    public Task<(bool Succeeded, string? Error)> ChangePasswordAsync(AuthenticatedUser user, string currentPassword, string newPassword, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var account = _db.Queryable<AiUser>().First(item => item.Id == user.Id && !item.IsDisabled);
        if (account == null) return Task.FromResult((false, (string?)"The account is unavailable."));
        if (!VerifyPassword(currentPassword, account.PasswordSalt, account.PasswordHash)) return Task.FromResult((false, (string?)"Current password is incorrect."));
        return ResetPasswordAsync(account.Id, newPassword, cancellationToken);
    }

    public Task<(AuthenticatedUser? User, string? Token)> LoginAsync(string username, string password, CancellationToken cancellationToken)
        => LoginCoreAsync(username, password, TimeSpan.FromDays(14), null, cancellationToken);

    public Task<(AuthenticatedUser? User, string? Token)> LoginPluginAsync(string username, string password, CancellationToken cancellationToken)
        => LoginCoreAsync(username, password, TimeSpan.FromHours(8), "deepseek-plugin", cancellationToken);

    public Task<(AuthenticatedUser? User, string? Token)> LoginKunBuddyAsync(string username, string password, CancellationToken cancellationToken)
        => LoginCoreAsync(username, password, TimeSpan.FromHours(8), "kunbuddy-client", cancellationToken);

    private Task<(AuthenticatedUser? User, string? Token)> LoginCoreAsync(string username, string password, TimeSpan lifetime, string? purpose, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var user = _db.Queryable<AiUser>().First(x => x.Username == username.Trim());
        if (user == null || user.IsDisabled || (purpose != null && string.Equals(user.Role, "customer", StringComparison.OrdinalIgnoreCase))
            || !VerifyPassword(password, user.PasswordSalt, user.PasswordHash))
            return Task.FromResult<(AuthenticatedUser?, string?)>((null, null));

        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(48));
        _db.Insertable(new AiUserSession
        {
            UserId = user.Id,
            TokenHash = HashToken(token),
            Purpose = purpose,
            ExpiresAt = DateTime.UtcNow.Add(lifetime)
        }).ExecuteCommand();
        return Task.FromResult<(AuthenticatedUser?, string?)>((new AuthenticatedUser(user.Id, user.Username, user.Role, user.CanCommitCode, user.Alias), token));
    }

    public Task<AuthenticatedUser?> TryGetCurrentUserAsync(HttpContext context, CancellationToken cancellationToken)
        => TryGetUserAsync(context, purpose: null, cancellationToken);

    public Task<AuthenticatedUser?> TryGetPluginUserAsync(HttpContext context, CancellationToken cancellationToken)
        => TryGetUserAsync(context, purpose: "deepseek-plugin", cancellationToken);

    public Task<AuthenticatedUser?> TryGetKunBuddyUserAsync(HttpContext context, CancellationToken cancellationToken)
        => TryGetUserAsync(context, purpose: "kunbuddy-client", cancellationToken);

    private Task<AuthenticatedUser?> TryGetUserAsync(HttpContext context, string? purpose, CancellationToken cancellationToken)
    {
        if (cancellationToken.IsCancellationRequested)
            return Task.FromCanceled<AuthenticatedUser?>(cancellationToken);
        var token = ResolveToken(context);
        if (purpose == "kunbuddy-client" && string.IsNullOrWhiteSpace(token))
            token = context.Request.Headers["x-api-key"].FirstOrDefault() ?? context.Request.Headers["x-goog-api-key"].FirstOrDefault();
        if (string.IsNullOrWhiteSpace(token))
            return Task.FromResult<AuthenticatedUser?>(null);
        var tokenHash = HashToken(token);
        var now = DateTime.UtcNow;
        var session = purpose is not null
            ? _db.Queryable<AiUserSession>().First(x => x.TokenHash == tokenHash && x.Purpose == purpose && x.RevokedAt == null && x.ExpiresAt > now)
            : _db.Queryable<AiUserSession>().First(x => x.TokenHash == tokenHash && x.Purpose == null && x.RevokedAt == null && x.ExpiresAt > now);
        if (session == null) return Task.FromResult<AuthenticatedUser?>(null);
        var user = _db.Queryable<AiUser>().First(x => x.Id == session.UserId && !x.IsDisabled);
        return Task.FromResult(user == null ? null : new AuthenticatedUser(user.Id, user.Username, user.Role, user.CanCommitCode, user.Alias));
    }

    public Task LogoutAsync(HttpContext context, CancellationToken cancellationToken)
    {
        var token = ResolveToken(context);
        if (!string.IsNullOrWhiteSpace(token))
        {
            _db.Updateable<AiUserSession>().SetColumns(x => x.RevokedAt == DateTime.UtcNow)
                .Where(x => x.TokenHash == HashToken(token) && x.RevokedAt == null).ExecuteCommand();
        }
        return Task.CompletedTask;
    }

    public Task EnsureInitialAdministratorAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (_db.Queryable<AiUser>().Any(item => item.Role == "admin" && !item.IsDisabled))
            return Task.CompletedTask;

        using var db = _db.CopyNew();
        var generatedLocalDevelopmentPassword = false;
        var username = _configuration["Authentication:InitialAdministratorUsername"]?.Trim();
        var password = _configuration["Authentication:InitialAdministratorPassword"];
        db.Ado.BeginTran();
        try
        {
            // Multiple instances can finish the schema checks before any administrator has been inserted.
            var lockResult = db.Ado.GetInt("""
                DECLARE @result int;
                EXEC @result = sys.sp_getapplock
                    @Resource=N'AiAgent initial administrator', @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=15000;
                SELECT @result;
                """);
            if (lockResult < 0)
                throw new InvalidOperationException("Could not acquire the initial administrator lock.");

            cancellationToken.ThrowIfCancellationRequested();
            if (!db.Queryable<AiUser>().Any(item => item.Role == "admin" && !item.IsDisabled))
            {
                var isEmptyPublishedDatabase = _environment.IsProduction() && !db.Queryable<AiUser>().Any();
                if (isEmptyPublishedDatabase
                    && (string.IsNullOrEmpty(username) || username == DefaultAdministratorUsername)
                    && string.IsNullOrEmpty(password))
                {
                    username = DefaultAdministratorUsername;
                    password = DefaultAdministratorPassword;
                }
                else if (string.IsNullOrEmpty(username) && string.IsNullOrEmpty(password)
                    && _environment.IsDevelopment() && !Console.IsErrorRedirected)
                {
                    username = DefaultAdministratorUsername;
                    password = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
                    generatedLocalDevelopmentPassword = true;
                }

                if (string.IsNullOrEmpty(username) || string.IsNullOrEmpty(password))
                    throw new InvalidOperationException("No usable administrator exists. To use a custom initial account or recover an existing database, set Authentication:InitialAdministratorUsername and Authentication:InitialAdministratorPassword.");
                if (!IsValidUsernameLength(username))
                    throw new InvalidOperationException("Authentication:InitialAdministratorUsername must contain 2-64 characters.");
                var isEmptyDatabaseDefault = isEmptyPublishedDatabase
                    && username == DefaultAdministratorUsername && password == DefaultAdministratorPassword;
                var isLocalDevelopmentSixDigitPassword = _environment.IsDevelopment()
                    && password.Length == 6 && password.All(char.IsAsciiDigit);
                if (password.Length < 16 && !isEmptyDatabaseDefault && !isLocalDevelopmentSixDigitPassword)
                    throw new InvalidOperationException("Authentication:InitialAdministratorPassword must contain at least 16 characters, except for exactly six numeric digits in local Development.");
                if (db.Queryable<AiUser>().Any(item => item.Username == username))
                    throw new InvalidOperationException("Authentication:InitialAdministratorUsername is already in use. Choose an unused username or recover an existing administrator.");

                db.Insertable(CreatePasswordAccount(username, password, null, "admin")).ExecuteCommand();
            }
            db.Ado.CommitTran();
        }
        catch
        {
            db.Ado.RollbackTran();
            throw;
        }
        if (generatedLocalDevelopmentPassword)
            Console.Error.WriteLine($"[AiAgent] Local development administrator created. Username: {username}; one-time password: {password}");
        return Task.CompletedTask;
    }

    private static AiUser CreatePasswordAccount(string username, string password, string? alias, string role)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        return new AiUser
        {
            Username = username,
            Alias = alias,
            Role = role,
            PasswordSalt = Convert.ToBase64String(salt),
            PasswordHash = HashPassword(password, salt)
        };
    }

    private static string HashPassword(string password, byte[] salt) => Convert.ToBase64String(Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password), salt, Iterations, HashAlgorithmName.SHA256, 32));
    private static bool VerifyPassword(string password, string salt, string expected) => CryptographicOperations.FixedTimeEquals(Convert.FromBase64String(HashPassword(password, Convert.FromBase64String(salt))), Convert.FromBase64String(expected));
    private static string HashToken(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
    private static string? ResolveToken(HttpContext context)
    {
        if (context.Request.Headers.Authorization.Count == 1)
        {
            var authorization = context.Request.Headers.Authorization.ToString();
            if (authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                var bearer = authorization["Bearer ".Length..].Trim();
                if (bearer.Length > 0) return bearer;
            }
        }
        return context.Request.Cookies.TryGetValue(CookieName, out var cookie) ? cookie : null;
    }
    private static string? NormalizeAlias(string? alias) => string.IsNullOrWhiteSpace(alias) ? null : alias.Trim();
}
