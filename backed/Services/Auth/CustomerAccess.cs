namespace AiAgent.Backend.Services.Auth;

// Authentication is handled separately. Each allowed chat action also checks room membership.
internal static class CustomerAccess
{
    internal static bool Allows(HttpRequest request)
    {
        var parts = request.Path.Value?.TrimEnd('/').ToLowerInvariant().Split('/');
        return (request.Method, parts) switch
        {
            ("GET", ["", "api", "v1", "settings", "ui"]) => true,
            ("GET", ["", "api", "v1", "bots", "directory" or "contacts" or "inbox" or "events"]) => true,
            ("POST", ["", "api", "v1", "bots", "heartbeat" or "direct"]) => true,
            ("GET", ["", "api", "v1", "bots", "rooms", _]) => true,
            ("GET", ["", "api", "v1", "bots", "rooms", _, "live" or "progress"]) => true,
            ("GET", ["", "api", "v1", "bots", "rooms", _, "entries", _, "images", _]) => true,
            ("POST", ["", "api", "v1", "bots", "rooms", _, "messages" or "read"]) => true,
            ("POST", ["", "api", "v1", "bots", "rooms", _, "turns", _, "stop"]) => true,
            ("POST", ["", "api", "v1", "chat", "attachments", "images" or "files" or "drawings"]) => true,
            ("GET", ["", "api", "v1", "chat", "attachments", _, "preview"]) => true,
            ("DELETE", ["", "api", "v1", "chat", "attachments", _]) => true,
            ("DELETE", ["", "api", "v1", "chat", "attachments", "files", _]) => true,
            _ => false
        };
    }
}
