namespace AiAgent.Backend.Dtos.ImageStudio;

public sealed record DesignChange(string Path, string? Content);
public sealed record DesignRequest(string Branch, string Directory = "", string? Head = null, string? Path = null,
    string? Target = null, string? Message = null, DesignChange[]? Files = null, string? Ticket = null, string? Stamp = null);
public sealed record DesignEntry(string Name, bool Folder, string Hash);
public sealed record DesignSnapshot(string Head, List<DesignEntry> Entries);
public sealed record DesignCommit(string Sha, string Target, string Ticket, bool Pushed);
public sealed record DesignBlob(string Content, string Hash, string Head);
