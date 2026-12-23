using AiAgent.Backend.Dtos.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.Auth;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/auth")]
public sealed class AuthAppService : IDynamicApiController
{
    private readonly IHttpContextAccessor _httpContextAccessor;
    private readonly IAuthService _authService;

    public AuthAppService(IHttpContextAccessor httpContextAccessor, IAuthService authService)
    {
        _httpContextAccessor = httpContextAccessor;
        _authService = authService;
    }

    [HttpGet("status")]
    public async Task<ActionResult<AuthStatusResponse>> Status(CancellationToken cancellationToken)
    {
        var request = new WebRequestAuthentication(_httpContextAccessor.HttpContext!, cancellationToken);
        var user = await request.LookupAsync(_authService.TryGetCurrentUserAsync);
        if (request.Disconnected) return new StatusCodeResult(StatusCodes.Status499ClientClosedRequest);
        return new AuthStatusResponse { Authenticated = user != null, UserId = user?.Id, Username = user?.Username, Alias = user?.Alias,
            Role = user?.IsCustomer == true ? "customer" : user?.IsAdministrator == true ? "admin" : "user",
            IsAdmin = user?.IsAdministrator == true, RegistrationEnabled = false };
    }

    [HttpPost("register")]
    public async Task<IActionResult> Register([FromBody] LoginRequest request, CancellationToken cancellationToken)
    {
        return new ObjectResult(new { message = "Public registration is disabled." }) { StatusCode = StatusCodes.Status403Forbidden };
    }

    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] LoginRequest request, CancellationToken cancellationToken)
    {
        var (user, token) = await _authService.LoginAsync(request.Username, request.Password, cancellationToken);
        if (user == null || token == null) return new UnauthorizedObjectResult(new { message = "账号或密码错误。" });
        _httpContextAccessor.HttpContext!.Response.Cookies.Append(AuthService.CookieName, token, new CookieOptions
        {
            HttpOnly = true,
            SameSite = SameSiteMode.Lax,
            Secure = _httpContextAccessor.HttpContext.Request.IsHttps,
            Expires = DateTimeOffset.UtcNow.AddDays(14),
            Path = "/"
        });
        return new OkObjectResult(new { ok = true, user_id = user.Id, username = user.Username });
    }

    [HttpPost("logout")]
    public async Task<IActionResult> Logout(CancellationToken cancellationToken)
    {
        var context = _httpContextAccessor.HttpContext!;
        await _authService.LogoutAsync(context, cancellationToken);
        context.Response.Cookies.Delete(AuthService.CookieName, new CookieOptions { Path = "/" });
        return new OkObjectResult(new { ok = true });
    }

    [HttpPost("plugin-login")]
    public async Task<IActionResult> PluginLogin([FromBody] LoginRequest request, CancellationToken cancellationToken)
    {
        var (user, token) = await _authService.LoginPluginAsync(request.Username, request.Password, cancellationToken);
        if (user == null || token == null) return new UnauthorizedObjectResult(new { message = "账号或密码错误。" });
        return new OkObjectResult(new { access_token = token, token_type = "Bearer", expires_in = 8 * 60 * 60, user_id = user.Id, username = user.Username });
    }

    [HttpPost("kunbuddy-login")]
    public async Task<IActionResult> KunBuddyLogin([FromBody] LoginRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Username) || request.Username.Length > 128 || string.IsNullOrEmpty(request.Password) || request.Password.Length > 4096)
            return new BadRequestObjectResult(new { message = "请输入有效的账号和密码。" });
        var (user, token) = await _authService.LoginKunBuddyAsync(request.Username, request.Password, cancellationToken);
        if (user is null || token is null) return new UnauthorizedObjectResult(new { message = "账号或密码错误。" });
        return new OkObjectResult(new { access_token = token, token_type = "Bearer", expires_in = 8 * 60 * 60,
            expires_at = DateTimeOffset.UtcNow.AddHours(8), user_id = user.Id, username = user.Username });
    }

    [HttpPost("change-password")]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest request, CancellationToken cancellationToken)
    {
        var context = _httpContextAccessor.HttpContext!;
        var user = await _authService.TryGetCurrentUserAsync(context, cancellationToken);
        if (user == null) return new UnauthorizedResult();
        var result = await _authService.ChangePasswordAsync(user, request.CurrentPassword, request.NewPassword, cancellationToken);
        if (!result.Succeeded) return new BadRequestObjectResult(new { message = result.Error });
        context.Response.Cookies.Delete(AuthService.CookieName, new CookieOptions { Path = "/" });
        return new OkObjectResult(new { ok = true });
    }
}
