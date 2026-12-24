using AiAgent.Backend.Services.PerformanceMonitor;
using AiAgent.Backend.Services.Chat.Orchestration;
using AiAgent.Backend.Services.TaskQueue;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Services.Chat.Llm;
using AiAgent.Backend.Services.Chat.Planning;
using AiAgent.Backend.Services.Chat.Prompting;
using AiAgent.Backend.Services.Chat.Retrieval;
using AiAgent.Backend.Services.CodeRepository;
using AiAgent.Backend.Services.DashboardApp;
using AiAgent.Backend.Services.Git;
using AiAgent.Backend.Services.Knowledge;
using AiAgent.Backend.Services.Parsing;
using AiAgent.Backend.Services.PythonWorkers;
using AiAgent.Backend.Services.Rag;
using AiAgent.Backend.Services.Settings;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Usage;
using AiAgent.Backend.Services.Memory;
using AiAgent.Backend.Services.PromptTemplate;
using AiAgent.Backend.Services.Bots;
using AiAgent.Backend.Services.Push;
using AiAgent.Backend.Services.WorkCanvas;
using AiAgent.Backend.Services.AgentRuntime;
using AiAgent.Backend.Services.TaskCenter;
using AiAgent.Backend.Services.ChangeAtlas;
using AiAgent.Backend.Middleware;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.OpenApi.Models;
using SqlSugar;
using System.Diagnostics;

var startupTimer = Stopwatch.StartNew();
var builder = WebApplication.CreateBuilder(args);
// Kept outside source control for local deployment settings and credentials.
builder.Configuration.AddJsonFile("appsettings.dev.json", optional: true, reloadOnChange: true);
if (builder.Environment.IsDevelopment())
{
    builder.Configuration.AddJsonFile("appsettings.local.json", optional: true, reloadOnChange: false);
}
builder.Inject();
var maxUploadBodyBytes = builder.Configuration.GetValue<long?>("Upload:MaxRequestBodySizeBytes")
    ?? 200L * 1024 * 1024;

builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = maxUploadBodyBytes;
});

builder.Services.AddControllers().AddDynamicApiControllers();
builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = maxUploadBodyBytes;
});
builder.Services.AddHttpClient();
builder.Services.AddHttpClient("CodeRuntimePreview").ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
{
    AllowAutoRedirect = false,
    UseProxy = false
});
builder.Services.AddHttpClient("DingTalkWebhook", client => client.Timeout = TimeSpan.FromSeconds(10)).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
{
    AllowAutoRedirect = false,
    UseProxy = false
});
builder.Services.AddHttpClient("DingTalkStreamGateway", client => client.Timeout = TimeSpan.FromSeconds(15)).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
{
    AllowAutoRedirect = false,
    UseProxy = false
});
builder.Services.AddHttpClient("DingTalkSessionWebhook", client => client.Timeout = TimeSpan.FromSeconds(15)).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
{
    AllowAutoRedirect = false,
    UseProxy = false
});
builder.Services.AddDataProtection();
builder.Services.AddPerformanceMonitor();
builder.Services.AddHttpContextAccessor();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(options =>
{
    options.SwaggerDoc("Settings", new OpenApiInfo
    {
        Title = "AiAgent Settings API",
        Version = "Settings",
        Description = "Settings and model configuration API for AiAgent."
    });
    options.SwaggerDoc("v1", new OpenApiInfo
    {
        Title = "AiAgent Backend API",
        Version = "v1",
        Description = "Settings and model configuration API for AiAgent."
    });
});
builder.Services.AddCors(options =>
{
    options.AddPolicy("AiAgentCors", policy =>
    {
        var origins = builder.Configuration.GetSection("Cors:Origins").Get<string[]>() ?? [];
        if (origins.Length == 0)
        {
            policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();
            return;
        }

        policy.WithOrigins(origins).AllowAnyHeader().AllowAnyMethod().AllowCredentials();
    });
});

builder.Services.AddSingleton<IModelCatalogService, ModelCatalogService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.ImageStudio.DesignImageGenerator>();
builder.Services.AddSingleton<AiAgent.Backend.Services.ImageStudio.IStudioCodexClient, AiAgent.Backend.Services.ImageStudio.StudioCodexClient>();
builder.Services.AddSingleton<ModelMetadataStore>();
builder.Services.AddSingleton<ModelDiscoveryService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.KunBuddy.KunBuddyGatewayService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.KunBuddy.KunBuddySessionService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.KunBuddy.ClientReleaseService>();
builder.Services.AddHttpClient("model-discovery").ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = System.Net.DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(10) });
builder.Services.AddHttpClient("kunbuddy-gateway").ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = System.Net.DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(10) });
builder.Services.AddSingleton<IAuthService, AuthService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Feedback.FeedbackStore>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Reading.ReadingStore>();
builder.Services.AddSingleton<IProjectAccessService, ProjectAccessService>();
builder.Services.AddSingleton<IMemoryService, MemoryService>();
builder.Services.AddSingleton<IMemoryCandidateService, MemoryCandidateService>();
builder.Services.AddHostedService<MemoryCandidateHostedService>();
builder.Services.AddSingleton<IAdminService, AdminService>();
builder.Services.AddSingleton<AdminHealthService>();
builder.Services.AddSingleton<AdminHealthHistoryStore>();
builder.Services.AddHostedService<AdminHealthHistoryWorker>();
builder.Services.AddSingleton<IChatSessionService, ChatSessionService>();
builder.Services.AddSingleton<ChatSessionShareService>();
builder.Services.AddSingleton<IWorkCanvasService, WorkCanvasService>();
builder.Services.AddSingleton<CanvasCollaborationService>();
builder.Services.AddSingleton<CanvasCollaborationWakeup>();
builder.Services.AddSingleton<AgentProviderSessionCapacity>();
builder.Services.AddSingleton<CanvasDispatchCapacity>();
builder.Services.AddSingleton<CanvasCollaborationMaterials>();
builder.Services.AddSingleton<CanvasCollaborationWorkspaces>();
builder.Services.AddSingleton<CanvasCollaborationDelivery>();
builder.Services.AddHostedService<CanvasCollaborationWorker>();
builder.Services.AddSingleton<RepositoryMaintenanceBuildService>();
builder.Services.AddSingleton<RepositoryMaintenanceService>();
builder.Services.AddHostedService<RepositoryMaintenanceHostedService>();
builder.Services.AddSingleton<IChangeAtlasGit, ChangeAtlasGitReader>();
builder.Services.AddSingleton<ChangeAtlasStore>();
builder.Services.AddSingleton<ChangeAtlasService>();
builder.Services.AddSingleton<ChangeAtlasAnalysisService>();
builder.Services.AddSingleton<IChatDebugTraceStore, ChatDebugTraceStore>();
builder.Services.AddSingleton<IPromptTemplateService, PromptTemplateService>();
builder.Services.AddSingleton<IModelProviderOptionsService, ModelProviderOptionsService>();
builder.Services.AddSingleton<IModelSchemaInitializer, ModelSchemaInitializer>();
builder.Services.AddSingleton<IKnowledgePathService, KnowledgePathService>();
builder.Services.AddTransient<KnowledgeTeamGitService>();
builder.Services.AddSingleton<IKnowledgeProviderConfigService, KnowledgeProviderConfigService>();
builder.Services.AddSingleton<IKnowledgeBaseManager, KnowledgeBaseManager>();
builder.Services.AddSingleton<IKnowledgeProgressHub, KnowledgeProgressHub>();
builder.Services.AddSingleton<IKnowledgeIndexMaterializer, KnowledgeIndexMaterializer>();
builder.Services.AddSingleton<IKnowledgeTaskRunner, KnowledgeTaskRunner>();
builder.Services.AddSingleton<IKnowledgeIngestionService, KnowledgeIngestionService>();
builder.Services.AddSingleton<KnowledgeOfficePreviewService>();
builder.Services.AddSingleton<KnowledgeCompilerSettings>();
builder.Services.AddSingleton<KnowledgeCompilationSkillService>();
builder.Services.AddSingleton<KnowledgeWorkspaceService>();
builder.Services.AddSingleton<KnowledgeContextService>();
builder.Services.AddSingleton<KnowledgeWikiRetrievalService>();
builder.Services.AddSingleton<KnowledgeSourceSearchService>();
builder.Services.AddSingleton<KnowledgeChainDiagnosticsService>();
builder.Services.AddSingleton<KnowledgeCompilationWorker>();
builder.Services.AddSingleton<KnowledgeResourceService>();
builder.Services.AddSingleton<KnowledgeProjectDirectoryService>();
builder.Services.AddSingleton<KnowledgeResourceCleanupService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Knowledge.KnowAgent.IKnowledgeAgentTools, AiAgent.Backend.Services.Knowledge.KnowAgent.KnowledgeAgentTools>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Knowledge.KnowAgent.KnowledgeAgentService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Knowledge.KnowAgent.KnowledgeAgentChatEngine>();
builder.Services.AddSingleton<KnowledgeSemanticStore>();
builder.Services.AddSingleton<KnowledgeResourceSemanticService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<KnowledgeCompilationWorker>());
builder.Services.AddSingleton<ITaskCenterService, TaskCenterService>();
builder.Services.AddSingleton<IPythonWorkerHost, PythonWorkerHost>();
builder.Services.AddSingleton<IDocumentParsingService, DocumentParsingService>();
builder.Services.AddSingleton<IDocumentConversionService, DocumentConversionService>();
builder.Services.AddSingleton<IRagPipelineFactory, RagPipelineFactory>();
builder.Services.AddSingleton<IRagService, RagService>();
builder.Services.AddSingleton<LlamaIndexPipeline>();
builder.Services.AddSingleton<IKnowledgeQueryPlanner, KnowledgeQueryPlanner>();
builder.Services.AddSingleton<IKnowledgeRetrievalService, KnowledgeRetrievalService>();
builder.Services.AddSingleton<ICodeRepositoryIndexService, CodeRepositoryIndexService>();
builder.Services.AddSingleton<ICodeRepositoryIndexProgressStore, CodeRepositoryIndexProgressStore>();
builder.Services.AddSingleton<IToolDispatcher, ToolDispatcher>();
builder.Services.AddSingleton<IChatPromptBuilder, ChatPromptBuilder>();
builder.Services.AddSingleton<ILlmChatClient, LlmChatClient>();
builder.Services.AddSingleton<TeamEvents>();
builder.Services.AddSingleton<BotService>();
builder.Services.AddHostedService<BotWorker>();
builder.Services.AddSingleton<ILabeledStepRunner, LabeledStepRunner>();
builder.Services.AddSingleton<IAgentLoop, AgentLoop>();
builder.Services.AddSingleton<INativeToolRouter, NativeToolRouter>();
builder.Services.AddSingleton<INativeToolClaimStore, NativeToolClaimStore>();
builder.Services.AddSingleton<INativeThreadHistoryStore, NativeThreadHistoryStore>();
builder.Services.AddSingleton<INativeTurnRunner, NativeTurnRunner>();
builder.Services.AddSingleton<IRuntimeEngine, NativeAgentRuntime>();
builder.Services.AddSingleton<IRuntimeRequestFactory, RuntimeRequestFactory>();
builder.Services.AddSingleton<IAgentRunStore, AgentRunStore>();
builder.Services.AddChatOrchestration();
builder.Services.AddSingleton<IRunCoordinator, RunCoordinator>();
builder.Services.AddSingleton<IAgentProviderDriver>(services => new CodexAgentProviderDriver(
    services.GetRequiredService<IConfiguration>(), () => services.GetRequiredService<ICodexChatService>()));
builder.Services.AddSingleton<AgentProviderRegistry>();
builder.Services.AddSingleton<IAgentProviderEnvironmentService, AgentProviderEnvironmentService>();
builder.Services.AddSingleton<ICodexModelPolicyService, CodexModelPolicyService>();
builder.Services.AddSingleton<IImageOcrPolicyService, ImageOcrPolicyService>();
builder.Services.AddSingleton<IChatImageAttachmentService, ChatImageAttachmentService>();
builder.Services.AddSingleton<IChatFileAttachmentService, ChatFileAttachmentService>();
builder.Services.AddSingleton<IChatUploadLibraryService, ChatUploadLibraryService>();
builder.Services.AddSingleton<IProjectReferenceContextService, ProjectReferenceContextService>();
builder.Services.AddSingleton<IMarkdownDocumentReferenceContextService, MarkdownDocumentReferenceContextService>();
builder.Services.AddSingleton<IProjectAgentMarkdownIndexContextService, ProjectAgentMarkdownIndexContextService>();
builder.Services.AddSingleton<IImageOcrService, ImageOcrService>();
builder.Services.AddSingleton<CodexChatService>();
builder.Services.AddSingleton<ICodexChatService>(services => services.GetRequiredService<CodexChatService>());
builder.Services.AddSingleton<ChatPromptSuggestionService>();
builder.Services.AddSingleton<IChatGoalControl>(services => services.GetRequiredService<CodexChatService>());
builder.Services.AddSingleton<IDshChatService, DshChatService>();
builder.Services.AddSingleton<IUsageStatisticsService, UsageStatisticsService>();
builder.Services.AddSingleton<ChatWebSocketHandler>();
builder.Services.AddSingleton<ICodeRepositoryManager, CodeRepositoryManager>();
builder.Services.AddSingleton<ICodeRuntimeManager, CodeRuntimeManager>();
builder.Services.AddSingleton<ChatRuntimeService>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Ontology.OntologyStore>();
builder.Services.AddSingleton<AiAgent.Backend.Services.Ontology.OntologySources>();
builder.Services.AddHttpClient("ontology-readonly", client => {
    client.Timeout = TimeSpan.FromSeconds(8);
    client.MaxResponseContentBufferSize = 65536;
}).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false });
builder.Services.AddTransient<CodeRuntimeAccessFilter>();
builder.Services.AddHostedService(provider => provider.GetRequiredService<ChatRuntimeService>());
builder.Services.AddSingleton<IGitWorkspaceService, GitWorkspaceService>();
builder.Services.AddSingleton<CodeRepositoryGitService>();
builder.Services.AddSingleton<ICodeRepositoryGitService>(services => services.GetRequiredService<CodeRepositoryGitService>());
builder.Services.AddSingleton<IProjectAutoGitUpdateService, ProjectAutoGitUpdateService>();
builder.Services.AddHostedService<ProjectAutoGitUpdateHostedService>();
builder.Services.AddSingleton<IProjectPushService, ProjectPushService>();
builder.Services.AddHostedService<ProjectPushHostedService>();
builder.Services.AddSingleton<IDingTalkGroupAgentService, DingTalkGroupAgentService>();
builder.Services.AddHostedService<DingTalkStreamHostedService>();
builder.Services.AddSingleton<IDashboardApplicationWorkspace, DashboardApplicationWorkspace>();
builder.Services.AddSingleton<IDashboardRuntimeService, DashboardRuntimeService>();
builder.Services.AddSingleton<IDashboardGitService, DashboardGitService>();
builder.Services.AddSingleton<ICodeRepositoryCloneWebSocketHandler, CodeRepositoryCloneWebSocketHandler>();
builder.Services.AddSingleton<ICodeRepositoryPackageWebSocketHandler, CodeRepositoryPackageWebSocketHandler>();
builder.Services.AddSingleton<ISqlSugarClient>(_ =>
{
    var connectionString = builder.Configuration.GetConnectionString("Default");
    
    return new SqlSugarScope(new ConnectionConfig
    {
        ConnectionString = connectionString,
        DbType = DbType.SqlServer,
        IsAutoCloseConnection = true,
        InitKeyType = InitKeyType.Attribute
    });
});

var app = builder.Build();
app.Logger.LogInformation("Backend startup services built in {ElapsedMs}ms.", startupTimer.ElapsedMilliseconds);
app.Lifetime.ApplicationStarted.Register(() =>
    app.Logger.LogInformation("Backend startup ready after {ElapsedMs}ms.", startupTimer.ElapsedMilliseconds));

if (builder.Configuration.GetValue("Database:CodeFirst", true))
{
    try
    {
        app.Services.GetRequiredService<IModelSchemaInitializer>().Initialize();
    }
    catch (Exception ex)
    {
        app.Logger.LogCritical(ex, "Model settings CodeFirst initialization failed. The application will not start with an incomplete database schema.");
        throw;
    }
}
else
{
    app.Logger.LogWarning("Database:CodeFirst is disabled. Pending database schema migrations, including project automatic Git update columns, will not be applied.");
}

try
{
    var administratorTimer = Stopwatch.StartNew();
    app.Logger.LogInformation("Backend startup administrator check started.");
    await app.Services.GetRequiredService<IAuthService>().EnsureInitialAdministratorAsync(CancellationToken.None);
    app.Logger.LogInformation("Backend startup administrator check completed in {ElapsedMs}ms.", administratorTimer.ElapsedMilliseconds);
}
catch (Exception ex)
{
    app.Logger.LogCritical(ex, "Administrator initialization failed. Startup is aborted.");
    throw;
}

app.UseMiddleware<RequestCancellationMiddleware>();
app.UseInject();

app.UseSwagger();
app.UseSwaggerUI(options =>
{
    options.SwaggerEndpoint("/swagger/Settings/swagger.json", "AiAgent Settings API");
    options.SwaggerEndpoint("/swagger/v1/swagger.json", "AiAgent Backend API v1");
    options.RoutePrefix = "swagger";
});

app.UseCors("AiAgentCors");
app.Use(async (context, next) =>
{
    var monitorRequest = context.Request.Path.StartsWithSegments(PerformanceMonitorEndpoints.Route);
    if (monitorRequest)
    {
        context.Response.Headers.CacheControl = "no-store";
        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } bodyLimit)
        {
            var isUpload = string.Equals(context.Request.Path.Value?.TrimEnd('/'), PerformanceMonitorEndpoints.UploadRoute, StringComparison.OrdinalIgnoreCase);
            bodyLimit.MaxRequestBodySize = isUpload ? 8L * 1024 * 1024 : 128 * 1024;
        }
        if (!HttpMethods.IsGet(context.Request.Method) &&
            context.Request.Headers["Sec-Fetch-Site"].ToString() is "cross-site" or "same-site")
        { context.Response.StatusCode = 403; return; }
    }
    if (PerformanceMonitorEndpoints.IsProbeUpload(context.Request))
    {
        if (!PerformanceMonitorEndpoints.CanIngestProbe(context)) { context.Response.StatusCode = 401; return; }
        await next();
        return;
    }
    if (context.Request.Path.StartsWithSegments("/api/v1") && !context.Request.Path.StartsWithSegments("/api/v1/auth"))
    {
        var auth = context.RequestServices.GetRequiredService<IAuthService>();
        var isDeepSeekPluginRequest = context.Request.Path.StartsWithSegments("/api/v1/deepseek-plugin");
        var isKunBuddyRequest = context.Request.Path.StartsWithSegments("/api/v1/kunbuddy");
        var request = new WebRequestAuthentication(context, context.RequestAborted);
        var user = await request.LookupAsync(isKunBuddyRequest ? auth.TryGetKunBuddyUserAsync
            : isDeepSeekPluginRequest ? auth.TryGetPluginUserAsync : auth.TryGetCurrentUserAsync);
        if (request.Disconnected)
        {
            context.Response.StatusCode = StatusCodes.Status499ClientClosedRequest;
            return;
        }
        if (user == null && ChatSessionShareAppService.IsPublicRead(context.Request))
        {
            await next();
            return;
        }
        if (user == null)
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await context.Response.WriteAsJsonAsync(new
            {
                message = isKunBuddyRequest ? "坤伴订阅登录已失效，请重新登录。" : isDeepSeekPluginRequest
                    ? "AiAgent 插件登录已失效，请在 DeepSeek Harness 中重新登录。"
                    : "请先登录。"
            }, context.RequestAborted);
            return;
        }
        if (user.IsCustomer && !CustomerAccess.Allows(context.Request))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await context.Response.WriteAsJsonAsync(new { message = "客户账号仅可使用团队聊天。" }, context.RequestAborted);
            return;
        }
        if (context.Request.Path.StartsWithSegments(AdminHealthEndpoint.Route) ||
            monitorRequest)
            context.Features.Set(user);
    }
    await next();
});
app.UseWebSockets();
app.Map("/api/v1/knowledge/ws", async context =>
{
    var hub = context.RequestServices.GetRequiredService<IKnowledgeProgressHub>();
    await hub.HandleClientAsync(context);
});
app.Map("/api/v1/chat/ws", async context =>
{
    var handler = context.RequestServices.GetRequiredService<ChatWebSocketHandler>();
    await handler.HandleClientAsync(context);
});
app.Map("/api/v1/code-repositories/clone/ws", async context =>
{
    var handler = context.RequestServices.GetRequiredService<ICodeRepositoryCloneWebSocketHandler>();
    await handler.HandleClientAsync(context);
});
app.Map("/api/v1/code-repositories/package/ws", async context =>
{
    var handler = context.RequestServices.GetRequiredService<ICodeRepositoryPackageWebSocketHandler>();
    await handler.HandleClientAsync(context);
});
app.MapGet("/", () => Results.Redirect("/swagger"));
app.MapGet(AdminHealthEndpoint.Route, AdminHealthEndpoint.ReadAsync);
app.MapGet(AdminHealthEndpoint.HistoryRoute, AdminHealthEndpoint.ReadHistoryAsync);
app.MapPerformanceMonitor();
app.MapControllers();
app.Run();
