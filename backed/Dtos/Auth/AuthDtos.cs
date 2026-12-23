using System.Text.Json.Serialization;

namespace AiAgent.Backend.Dtos.Auth;

public sealed class LoginRequest
{
    [JsonPropertyName("username")] public string Username { get; set; } = string.Empty;
    [JsonPropertyName("password")] public string Password { get; set; } = string.Empty;
}

public sealed class AuthStatusResponse
{
    [JsonPropertyName("authenticated")] public bool Authenticated { get; set; }
    [JsonPropertyName("user_id")] public string? UserId { get; set; }
    [JsonPropertyName("username")] public string? Username { get; set; }
    [JsonPropertyName("alias")] public string? Alias { get; set; }
    [JsonPropertyName("is_admin")] public bool IsAdmin { get; set; }
    [JsonPropertyName("role")] public string Role { get; set; } = "user";
    [JsonPropertyName("registration_enabled")] public bool RegistrationEnabled { get; set; }
}

public sealed class ChangePasswordRequest
{
    [JsonPropertyName("current_password")] public string CurrentPassword { get; set; } = string.Empty;
    [JsonPropertyName("new_password")] public string NewPassword { get; set; } = string.Empty;
}
