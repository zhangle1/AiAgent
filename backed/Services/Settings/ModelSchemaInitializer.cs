using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.Admin;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.Git;
using AiAgent.Backend.Entities.Knowledge;
using AiAgent.Backend.Entities.Settings;
using AiAgent.Backend.Entities.Usage;
using AiAgent.Backend.Entities.Memory;
using AiAgent.Backend.Entities.PromptTemplate;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Entities.Push;
using AiAgent.Backend.Entities.Task;
using AiAgent.Backend.Entities.WorkCanvas;
using SqlSugar;
using System.Diagnostics;

namespace AiAgent.Backend.Services.Settings;

/// <summary>
/// 模型、设置和知识库表结构初始化实现。
/// </summary>
public sealed class ModelSchemaInitializer : IModelSchemaInitializer
{
    private readonly ISqlSugarClient _db;
    private readonly ILogger<ModelSchemaInitializer> _logger;
    private readonly StartupSchemaSnapshot? _snapshot;

    /// <summary>
    /// 初始化模型设置表结构初始化器，用于启动时补齐数据库表和默认供应商数据。
    /// </summary>
    public ModelSchemaInitializer(ISqlSugarClient db, ILogger<ModelSchemaInitializer> logger, IHostEnvironment? environment = null)
    {
        _db = db;
        _logger = logger;
        if (environment is not null)
            _snapshot = new StartupSchemaSnapshot(logger, environment.ContentRootPath, () => StartupSchemaSnapshot.ReadSqlServerFingerprint(db));
    }

    /// <summary>
    /// 初始化表结构、补充索引并写入 provider 种子数据。
    /// </summary>
    public void Initialize()
    {
        var total = Stopwatch.StartNew();
        _logger.LogInformation("Database startup initialization started.");
        RunStage("chat-compatibility", () => {
            EnsureChatSessionColumns();
            EnsureChatProjectPreferenceTable();
            EnsureChatSidebarPreferenceTable();
        });
        var schemaMatches = false;
        if (_snapshot is not null) RunStage("schema-fingerprint", () => schemaMatches = _snapshot.MatchesCurrent());
        if (schemaMatches)
        {
            _logger.LogInformation("Database startup table schema already verified for this build.");
        }
        else
        {
            RunStage("entity-tables", InitEntityTables);
            RunStage("canvas-tables", () => InitializeTables(typeof(AiWorkCanvas), typeof(AiWorkCanvasNode), typeof(AiWorkCanvasEdge), typeof(AiCanvasDelivery), typeof(AiWorkCanvasRun), typeof(AiWorkCanvasRunNode), typeof(AiWorkCanvasCollaboration), typeof(AiWorkCanvasCollaborationEvent), typeof(AiWorkCanvasWorkspace), typeof(AiWorkCanvasMaterialTurn), typeof(AiWorkCanvasMaterialRevision)));
        }

        // InitTables creates the table for a new database. Existing tables need
        // an explicit additive migration because SqlSugar does not reliably add
        // newly introduced columns to legacy tables.
        RunStage("additive-columns", () => {
            EnsureProjectAutoGitUpdateColumns();
            EnsurePushColumns();
            EnsureColumns();
        });
        RunStage("indexes", EnsureIndexes);
        RunStage("provider-seed", SeedProviders);
        if (!schemaMatches && _snapshot is not null) RunStage("schema-snapshot", _snapshot.SaveCurrent);
        _logger.LogInformation("Database startup initialization completed in {ElapsedMs}ms.", total.ElapsedMilliseconds);
    }

    private void InitEntityTables()
    {
        _db.Ado.ExecuteCommand(CodeProjectTextMigration.Sql);
        _db.Ado.ExecuteCommand(LegacyUnicodeTextMigration.Sql);
        InitializeTables(
            typeof(AiModelProvider),
            typeof(AiModelProfile),
            typeof(AiModel),
            typeof(AiModelDiagnosticRun),
            typeof(AiSettingSnapshot),
            typeof(AiKnowledgeBase),
            typeof(AiKnowledgeDocument),
            typeof(AiKnowledgeParsedDocument),
            typeof(AiKnowledgeArtifact),
            typeof(AiKnowledgeIndexVersion),
            typeof(AiKnowledgeChunk),
            typeof(AiKnowledgeJob),
            typeof(AiKnowledgeContextNode),
            typeof(AiKnowledgeDirectory),
            typeof(AiCodeProject),
            typeof(AiProjectMarkdownDocument),
            typeof(AiCodeRepository),
            typeof(AiCodeRepositoryRunProfile),
            typeof(AiCodeRepositoryFile),
            typeof(AiCodeChangeSet),
            typeof(AiCodeChangeSetRepository),
            typeof(AiRepositoryMaintenancePlan),
            typeof(AiRepositoryMaintenanceRun),
            typeof(AiUser),
            typeof(AiUserCodeProject),
            typeof(AiUserSession),
            typeof(AiChatSession),
            typeof(AiChatSessionShare),
            typeof(AiChatMessage),
            typeof(AiChatDebugTrace),
            typeof(AiChatCommand),
            typeof(AiChatCommandEvent),
            typeof(AiChatDelivery),
            typeof(AiAdminHealthDay),
            typeof(AiAgentRun),
            typeof(AiAgentRunEvent),
            typeof(AiAgentToolClaim),
            typeof(AiPromptTemplate),
            typeof(AiPromptTemplateUserState),
            typeof(AiBotRoom),
            typeof(AiBotEntry),
            typeof(AiBotRevision),
            typeof(AiBotPatrol),
            typeof(AiMemoryItem),
            typeof(AiMemoryObservation),
            typeof(AiMemoryCandidate),
            typeof(AiUsageRecord),
            typeof(AiGitAccount),
            typeof(AiProjectTask),
            typeof(AiPushChannel),
            typeof(AiProjectPushBinding),
            typeof(AiPushOutboxMessage),
            typeof(AiPushAuditLog),
            typeof(AiDingTalkGroupAgentSession));
    }

    private void InitializeTables(params Type[] entities)
    {
        // SqlSugar opens a transaction per entity unless the current connection already has one.
        var ado = _db.Ado;
        ado.BeginTran();
        try
        {
            _db.CodeFirst.InitTables(entities);
            ado.CommitTran();
        }
        catch
        {
            ado.RollbackTran();
            throw;
        }
    }

    private void RunStage(string stage, Action action)
    {
        var timer = Stopwatch.StartNew();
        _logger.LogInformation("Database startup stage {Stage} started.", stage);
        try { action(); }
        catch
        {
            _logger.LogWarning("Database startup stage {Stage} failed after {ElapsedMs}ms.", stage, timer.ElapsedMilliseconds);
            throw;
        }
        _logger.LogInformation("Database startup stage {Stage} completed in {ElapsedMs}ms.", stage, timer.ElapsedMilliseconds);
    }

    private void EnsureColumns()
    {
        ExecuteIndexSql("""
IF COL_LENGTH(N'dbo.ai_bot_room', N'GroupPolicy') IS NULL
    ALTER TABLE dbo.ai_bot_room ADD GroupPolicy VARCHAR(1024) NULL;
IF COL_LENGTH(N'dbo.ai_bot_room', N'Participants') IS NULL
    ALTER TABLE dbo.ai_bot_room ADD Participants NVARCHAR(MAX) NULL;
IF COL_LENGTH(N'dbo.ai_bot_room', N'Inbox') IS NULL
    ALTER TABLE dbo.ai_bot_room ADD Inbox NVARCHAR(MAX) NULL;
IF COL_LENGTH(N'dbo.ai_bot_entry', N'SenderId') IS NULL
    ALTER TABLE dbo.ai_bot_entry ADD SenderId VARCHAR(64) NULL;
IF COL_LENGTH(N'dbo.ai_bot_entry', N'Attachments') IS NULL
    ALTER TABLE dbo.ai_bot_entry ADD Attachments NVARCHAR(MAX) NULL;
IF COL_LENGTH(N'dbo.ai_bot_entry', N'HistoryIds') IS NULL
    ALTER TABLE dbo.ai_bot_entry ADD HistoryIds VARCHAR(320) NULL;
IF COL_LENGTH(N'dbo.ai_bot_room', N'Effort') IS NULL
    ALTER TABLE dbo.ai_bot_room ADD Effort VARCHAR(16) NULL;
IF COL_LENGTH(N'dbo.ai_bot_entry', N'Model') IS NULL
    ALTER TABLE dbo.ai_bot_entry ADD Model VARCHAR(256) NULL;
IF COL_LENGTH(N'dbo.ai_bot_entry', N'Effort') IS NULL
    ALTER TABLE dbo.ai_bot_entry ADD Effort VARCHAR(16) NULL;

IF COL_LENGTH(N'dbo.ai_model', N'SupportedDimensions') IS NULL
    ALTER TABLE dbo.ai_model ADD SupportedDimensions NVARCHAR(256) NULL;

IF COL_LENGTH(N'dbo.ai_model', N'SupportsNativeToolCalling') IS NULL
    ALTER TABLE dbo.ai_model ADD SupportsNativeToolCalling BIT NULL;

IF COL_LENGTH(N'dbo.ai_code_repository', N'ProjectId') IS NULL
    ALTER TABLE dbo.ai_code_repository ADD ProjectId BIGINT NULL;

IF COL_LENGTH(N'dbo.ai_code_repository', N'GitAccountId') IS NULL
    ALTER TABLE dbo.ai_code_repository ADD GitAccountId BIGINT NULL;

IF OBJECT_ID(N'dbo.ai_work_canvas_collaboration_event', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_work_canvas_collaboration_event', N'AnnouncementCommandId') IS NULL
        ALTER TABLE dbo.ai_work_canvas_collaboration_event ADD AnnouncementCommandId NVARCHAR(32) NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_collaboration_event', N'AnnouncementVersion') IS NULL
        ALTER TABLE dbo.ai_work_canvas_collaboration_event ADD AnnouncementVersion INT NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_collaboration_event', N'AnnouncementText') IS NULL
        ALTER TABLE dbo.ai_work_canvas_collaboration_event ADD AnnouncementText NVARCHAR(2000) NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_collaboration_event', N'AnnouncementAuthor') IS NULL
        ALTER TABLE dbo.ai_work_canvas_collaboration_event ADD AnnouncementAuthor NVARCHAR(128) NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_collaboration_event', N'FollowupId') IS NULL
        ALTER TABLE dbo.ai_work_canvas_collaboration_event ADD FollowupId NVARCHAR(32) NULL;
END

IF OBJECT_ID(N'dbo.ai_work_canvas_workspace', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_work_canvas_workspace', N'ChangeSetId') IS NULL
        ALTER TABLE dbo.ai_work_canvas_workspace ADD ChangeSetId BIGINT NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_workspace', N'DeliveryCheckoutId') IS NULL
        ALTER TABLE dbo.ai_work_canvas_workspace ADD DeliveryCheckoutId NVARCHAR(32) NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_workspace', N'DeliveryCommit') IS NULL
        ALTER TABLE dbo.ai_work_canvas_workspace ADD DeliveryCommit NVARCHAR(64) NULL;
    IF COL_LENGTH(N'dbo.ai_work_canvas_workspace', N'DeliveryRemoteFingerprint') IS NULL
        ALTER TABLE dbo.ai_work_canvas_workspace ADD DeliveryRemoteFingerprint NVARCHAR(64) NULL;
END

IF OBJECT_ID(N'dbo.ai_code_change_set', N'U') IS NOT NULL
   AND COL_LENGTH(N'dbo.ai_code_change_set', N'Source') IS NULL
    ALTER TABLE dbo.ai_code_change_set ADD Source NVARCHAR(32) NULL;

IF COL_LENGTH(N'dbo.ai_project_markdown_document', N'DirectoryPath') IS NULL
    ALTER TABLE dbo.ai_project_markdown_document ADD DirectoryPath NVARCHAR(512) NULL;

-- Knowledge compilation jobs existed before UpdatedAt was added to the
-- entity. Keep existing installations compatible with the current worker,
-- which reads and writes this column while polling the task queue.
IF OBJECT_ID(N'dbo.ai_knowledge_job', N'U') IS NOT NULL
   AND COL_LENGTH(N'dbo.ai_knowledge_job', N'UpdatedAt') IS NULL
    ALTER TABLE dbo.ai_knowledge_job ADD UpdatedAt DATETIME2 NULL;

IF OBJECT_ID(N'dbo.ai_project_task', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_project_task', N'WorkItemId') IS NULL
        ALTER TABLE dbo.ai_project_task ADD WorkItemId NVARCHAR(64) NULL;
    IF COL_LENGTH(N'dbo.ai_project_task', N'WorkItemType') IS NULL
        ALTER TABLE dbo.ai_project_task ADD WorkItemType NVARCHAR(64) NULL;
    IF COL_LENGTH(N'dbo.ai_project_task', N'Creator') IS NULL
        ALTER TABLE dbo.ai_project_task ADD Creator NVARCHAR(64) NULL;
    IF COL_LENGTH(N'dbo.ai_project_task', N'Collaborators') IS NULL
        ALTER TABLE dbo.ai_project_task ADD Collaborators NVARCHAR(1024) NULL;
    IF COL_LENGTH(N'dbo.ai_project_task', N'Priority') IS NULL
        ALTER TABLE dbo.ai_project_task ADD Priority NVARCHAR(32) NULL;
    IF COL_LENGTH(N'dbo.ai_project_task', N'Labels') IS NULL
        ALTER TABLE dbo.ai_project_task ADD Labels NVARCHAR(512) NULL;
    IF COL_LENGTH(N'dbo.ai_project_task', N'ExternalCreatedAt') IS NULL
        ALTER TABLE dbo.ai_project_task ADD ExternalCreatedAt DATETIME2 NULL;
END

IF COL_LENGTH(N'dbo.ai_user', N'Role') IS NULL
    ALTER TABLE dbo.ai_user ADD Role NVARCHAR(16) NOT NULL CONSTRAINT DF_ai_user_Role DEFAULT N'user';

IF COL_LENGTH(N'dbo.ai_user', N'Alias') IS NULL
    ALTER TABLE dbo.ai_user ADD Alias NVARCHAR(64) NULL;

IF COL_LENGTH(N'dbo.ai_user', N'CanCommitCode') IS NULL
    ALTER TABLE dbo.ai_user ADD CanCommitCode BIT NULL CONSTRAINT DF_ai_user_CanCommitCode DEFAULT 0;

IF COL_LENGTH(N'dbo.ai_user_session', N'Purpose') IS NULL
    ALTER TABLE dbo.ai_user_session ADD Purpose NVARCHAR(32) NULL;

IF OBJECT_ID(N'dbo.ai_code_repo_run', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_code_repo_run', N'TestScript') IS NULL
        ALTER TABLE dbo.ai_code_repo_run ADD TestScript NVARCHAR(128) NULL;
    IF COL_LENGTH(N'dbo.ai_code_repo_run', N'PreferredPort') IS NULL
        ALTER TABLE dbo.ai_code_repo_run ADD PreferredPort INT NULL;
END

""");
    }

    private void EnsureProjectAutoGitUpdateColumns()
    {
        ExecuteIndexSql("""
IF OBJECT_ID(N'ai_code_project', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'ai_code_project', N'AutoUpdOn') IS NULL
        ALTER TABLE ai_code_project ADD AutoUpdOn BIT NULL CONSTRAINT DF_ai_code_project_AutoUpdOn DEFAULT 0;
    IF COL_LENGTH(N'ai_code_project', N'AutoUpdHours') IS NULL
        ALTER TABLE ai_code_project ADD AutoUpdHours INT NULL CONSTRAINT DF_ai_code_project_AutoUpdHours DEFAULT 24;
    IF COL_LENGTH(N'ai_code_project', N'AutoUpdAttemptAt') IS NULL
        ALTER TABLE ai_code_project ADD AutoUpdAttemptAt DATETIME2 NULL;
    IF COL_LENGTH(N'ai_code_project', N'AutoUpdSuccessAt') IS NULL
        ALTER TABLE ai_code_project ADD AutoUpdSuccessAt DATETIME2 NULL;
    IF COL_LENGTH(N'ai_code_project', N'AutoUpdResult') IS NULL
        ALTER TABLE ai_code_project ADD AutoUpdResult NVARCHAR(1024) NULL;

    IF COL_LENGTH(N'ai_code_project', N'AutoGitUpdateEnabled') IS NOT NULL
        EXEC(N'UPDATE ai_code_project SET AutoUpdOn = AutoGitUpdateEnabled;');
    IF COL_LENGTH(N'ai_code_project', N'AutoGitUpdateIntervalHours') IS NOT NULL
        EXEC(N'UPDATE ai_code_project SET AutoUpdHours = AutoGitUpdateIntervalHours;');
    IF COL_LENGTH(N'ai_code_project', N'AutoGitUpdateLastAttemptedAt') IS NOT NULL
        EXEC(N'UPDATE ai_code_project SET AutoUpdAttemptAt = AutoGitUpdateLastAttemptedAt WHERE AutoGitUpdateLastAttemptedAt IS NOT NULL;');
    IF COL_LENGTH(N'ai_code_project', N'AutoGitUpdateLastSucceededAt') IS NOT NULL
        EXEC(N'UPDATE ai_code_project SET AutoUpdSuccessAt = AutoGitUpdateLastSucceededAt WHERE AutoGitUpdateLastSucceededAt IS NOT NULL;');
    IF COL_LENGTH(N'ai_code_project', N'AutoGitUpdateLastResult') IS NOT NULL
        EXEC(N'UPDATE ai_code_project SET AutoUpdResult = AutoGitUpdateLastResult WHERE AutoGitUpdateLastResult IS NOT NULL;');
END
""");
    }

    private void EnsurePushColumns()
    {
        ExecuteIndexSql("""
IF OBJECT_ID(N'dbo.ai_push_channel', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_push_channel', N'DingTalkRobotCode') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD DingTalkRobotCode NVARCHAR(128) NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamClientId') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamClientId NVARCHAR(128) NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamClientSecretProtected') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamClientSecretProtected NVARCHAR(MAX) NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamEnabled') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamEnabled BIT NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamStatus') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamStatus NVARCHAR(32) NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamLastErrorCode') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamLastErrorCode NVARCHAR(128) NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamConnectedAt') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamConnectedAt DATETIME2 NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamLastFrameAt') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamLastFrameAt DATETIME2 NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamLastCallbackAt') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamLastCallbackAt DATETIME2 NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamReconnectAttempt') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamReconnectAttempt INT NULL;
    IF COL_LENGTH(N'dbo.ai_push_channel', N'StreamNextReconnectAt') IS NULL
        ALTER TABLE dbo.ai_push_channel ADD StreamNextReconnectAt DATETIME2 NULL;
END

IF OBJECT_ID(N'dbo.ai_dingtalk_group_agent_session', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_dingtalk_group_agent_session', N'ProcessingStartedAt') IS NULL
        ALTER TABLE dbo.ai_dingtalk_group_agent_session ADD ProcessingStartedAt DATETIME2 NULL;
END
""");
    }

    private void EnsureChatSessionColumns()
    {
        ExecuteIndexSql("""
IF OBJECT_ID(N'dbo.ai_chat_session', N'U') IS NOT NULL
BEGIN
    IF COL_LENGTH(N'dbo.ai_chat_session', N'GoalJson') IS NULL
        ALTER TABLE dbo.ai_chat_session ADD GoalJson NVARCHAR(MAX) NULL;
    IF COL_LENGTH(N'dbo.ai_chat_session', N'CodeProjectId') IS NULL
        ALTER TABLE dbo.ai_chat_session ADD CodeProjectId BIGINT NULL;
    ELSE IF COLUMNPROPERTY(OBJECT_ID(N'dbo.ai_chat_session'), N'CodeProjectId', 'AllowsNull') = 0
        ALTER TABLE dbo.ai_chat_session ALTER COLUMN CodeProjectId BIGINT NULL;

    IF COL_LENGTH(N'dbo.ai_chat_session', N'SortOrder') IS NULL
        ALTER TABLE dbo.ai_chat_session ADD SortOrder INT NULL;
    ELSE IF COLUMNPROPERTY(OBJECT_ID(N'dbo.ai_chat_session'), N'SortOrder', 'AllowsNull') = 0
        ALTER TABLE dbo.ai_chat_session ALTER COLUMN SortOrder INT NULL;

    IF COL_LENGTH(N'dbo.ai_chat_session', N'Priority') IS NULL
        ALTER TABLE dbo.ai_chat_session ADD Priority NVARCHAR(16) NULL;
    ELSE IF COLUMNPROPERTY(OBJECT_ID(N'dbo.ai_chat_session'), N'Priority', 'AllowsNull') = 0
        ALTER TABLE dbo.ai_chat_session ALTER COLUMN Priority NVARCHAR(16) NULL;

    IF COL_LENGTH(N'dbo.ai_chat_session', N'IsPinned') IS NULL
        ALTER TABLE dbo.ai_chat_session ADD IsPinned BIT NULL;
    ELSE IF COLUMNPROPERTY(OBJECT_ID(N'dbo.ai_chat_session'), N'IsPinned', 'AllowsNull') = 0
        ALTER TABLE dbo.ai_chat_session ALTER COLUMN IsPinned BIT NULL;

    IF COL_LENGTH(N'dbo.ai_chat_session', N'IsArchived') IS NULL
        ALTER TABLE dbo.ai_chat_session ADD IsArchived BIT NOT NULL CONSTRAINT DF_ai_chat_session_IsArchived DEFAULT 0;
END
""");
    }

    private void EnsureChatProjectPreferenceTable()
    {
        ExecuteIndexSql("""
IF OBJECT_ID(N'dbo.ai_chat_proj_pref', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.ai_chat_proj_pref
    (
        Id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ai_chat_proj_pref PRIMARY KEY,
        UserId NVARCHAR(64) NOT NULL,
        CodeProjectId BIGINT NOT NULL,
        IsPinned BIT NOT NULL CONSTRAINT DF_ai_chat_proj_pref_IsPinned DEFAULT 0,
        IsArchived BIT NOT NULL CONSTRAINT DF_ai_chat_proj_pref_IsArchived DEFAULT 0,
        SortMode NVARCHAR(16) NOT NULL CONSTRAINT DF_ai_chat_proj_pref_SortMode DEFAULT N'updated',
        UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_ai_chat_proj_pref_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
END
ELSE
BEGIN
    -- The preference table is owned by this additive migration.  Do not let
    -- SqlSugar CodeFirst alter its existing columns: SQL Server default
    -- constraints must be dropped before an ALTER COLUMN operation.
    IF COL_LENGTH(N'dbo.ai_chat_proj_pref', N'UserId') IS NULL
        ALTER TABLE dbo.ai_chat_proj_pref ADD UserId NVARCHAR(64) NULL;
    IF COL_LENGTH(N'dbo.ai_chat_proj_pref', N'CodeProjectId') IS NULL
        ALTER TABLE dbo.ai_chat_proj_pref ADD CodeProjectId BIGINT NULL;
    IF COL_LENGTH(N'dbo.ai_chat_proj_pref', N'IsPinned') IS NULL
        ALTER TABLE dbo.ai_chat_proj_pref ADD IsPinned BIT NULL;
    IF COL_LENGTH(N'dbo.ai_chat_proj_pref', N'IsArchived') IS NULL
        ALTER TABLE dbo.ai_chat_proj_pref ADD IsArchived BIT NOT NULL CONSTRAINT DF_ai_chat_proj_pref_IsArchived DEFAULT 0;
    IF COL_LENGTH(N'dbo.ai_chat_proj_pref', N'SortMode') IS NULL
        ALTER TABLE dbo.ai_chat_proj_pref ADD SortMode NVARCHAR(16) NULL;
    IF COL_LENGTH(N'dbo.ai_chat_proj_pref', N'UpdatedAt') IS NULL
        ALTER TABLE dbo.ai_chat_proj_pref ADD UpdatedAt DATETIME2 NULL;
END
""");
    }

    private void EnsureChatSidebarPreferenceTable()
    {
        ExecuteIndexSql("""
IF OBJECT_ID(N'dbo.ai_chat_sidebar_pref', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.ai_chat_sidebar_pref
    (
        Id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ai_chat_sidebar_pref PRIMARY KEY,
        UserId NVARCHAR(64) NOT NULL,
        ProjectSortMode NVARCHAR(16) NOT NULL CONSTRAINT DF_ai_chat_sidebar_pref_ProjectSortMode DEFAULT N'recent',
        UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_ai_chat_sidebar_pref_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
END
""");
    }

    private void EnsureIndexes()
    {
        var statements = new List<string>();
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_bot_room_owner' AND object_id = OBJECT_ID(N'dbo.ai_bot_room'))
    CREATE INDEX IX_ai_bot_room_owner ON dbo.ai_bot_room(UserId, ProjectId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_bot_entry_request' AND object_id = OBJECT_ID(N'dbo.ai_bot_entry'))
    CREATE UNIQUE INDEX UX_ai_bot_entry_request ON dbo.ai_bot_entry(RoomId, RequestKey);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_bot_entry_room' AND object_id = OBJECT_ID(N'dbo.ai_bot_entry'))
    CREATE INDEX IX_ai_bot_entry_room ON dbo.ai_bot_entry(RoomId, Id);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_bot_entry_state' AND object_id = OBJECT_ID(N'dbo.ai_bot_entry'))
    CREATE INDEX IX_ai_bot_entry_state ON dbo.ai_bot_entry(State, Id);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_bot_revision_file' AND object_id = OBJECT_ID(N'dbo.ai_bot_revision'))
    CREATE INDEX IX_ai_bot_revision_file ON dbo.ai_bot_revision(BotId, FileName, Id);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_chat_sidebar_pref_UserId' AND object_id = OBJECT_ID(N'dbo.ai_chat_sidebar_pref'))
    CREATE UNIQUE INDEX UX_ai_chat_sidebar_pref_UserId ON dbo.ai_chat_sidebar_pref(UserId);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_model_provider_Service_Code' AND object_id = OBJECT_ID(N'dbo.ai_model_provider'))
    CREATE UNIQUE INDEX UX_ai_model_provider_Service_Code ON dbo.ai_model_provider(ServiceType, ProviderCode) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_model_profile_Service_Active' AND object_id = OBJECT_ID(N'dbo.ai_model_profile'))
    CREATE INDEX IX_ai_model_profile_Service_Active ON dbo.ai_model_profile(ServiceType, IsActive) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_model_profile_OneActive' AND object_id = OBJECT_ID(N'dbo.ai_model_profile'))
    CREATE UNIQUE INDEX UX_ai_model_profile_OneActive ON dbo.ai_model_profile(ServiceType) WHERE IsDeleted = 0 AND IsActive = 1;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_model_Profile' AND object_id = OBJECT_ID(N'dbo.ai_model'))
    CREATE INDEX IX_ai_model_Profile ON dbo.ai_model(ProfileId, SortOrder) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_model_Profile_ModelId' AND object_id = OBJECT_ID(N'dbo.ai_model'))
    CREATE UNIQUE INDEX UX_ai_model_Profile_ModelId ON dbo.ai_model(ProfileId, ModelId) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_model_diagnostic_run_Service_Time' AND object_id = OBJECT_ID(N'dbo.ai_model_diagnostic_run'))
    CREATE INDEX IX_ai_model_diagnostic_run_Service_Time ON dbo.ai_model_diagnostic_run(ServiceType, StartedAt DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_setting_snapshot_Key_Time' AND object_id = OBJECT_ID(N'dbo.ai_setting_snapshot'))
    CREATE INDEX IX_ai_setting_snapshot_Key_Time ON dbo.ai_setting_snapshot(SettingKey, AppliedAt DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_prompt_template_Visible' AND object_id = OBJECT_ID(N'dbo.ai_prompt_template'))
    CREATE INDEX IX_ai_prompt_template_Visible ON dbo.ai_prompt_template(IsDeleted, Visibility, Stage, UpdatedAt DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_prompt_template_user_state_User_Template' AND object_id = OBJECT_ID(N'dbo.ai_prompt_template_user_state'))
    CREATE UNIQUE INDEX UX_ai_prompt_template_user_state_User_Template ON dbo.ai_prompt_template_user_state(UserId, TemplateId);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_knowledge_base_Name' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_base'))
    CREATE UNIQUE INDEX UX_ai_knowledge_base_Name ON dbo.ai_knowledge_base(Name) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_knowledge_document_Kb_Status' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_document'))
    CREATE INDEX IX_ai_knowledge_document_Kb_Status ON dbo.ai_knowledge_document(KnowledgeBaseId, Status) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_knowledge_parsed_document_Document' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_parsed_document'))
    CREATE INDEX IX_ai_knowledge_parsed_document_Document ON dbo.ai_knowledge_parsed_document(DocumentId, CreatedAt DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_knowledge_artifact_Document' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_artifact'))
    CREATE INDEX IX_ai_knowledge_artifact_Document ON dbo.ai_knowledge_artifact(DocumentId, CreatedAt DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_knowledge_index_version_Kb_Status' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_index_version'))
    CREATE INDEX IX_ai_knowledge_index_version_Kb_Status ON dbo.ai_knowledge_index_version(KnowledgeBaseId, Status, VersionNo DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_knowledge_chunk_Version' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_chunk'))
    CREATE INDEX IX_ai_knowledge_chunk_Version ON dbo.ai_knowledge_chunk(IndexVersionId, DocumentId, ChunkNo);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_knowledge_job_Kb_Status' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_job'))
    CREATE INDEX IX_ai_knowledge_job_Kb_Status ON dbo.ai_knowledge_job(KnowledgeBaseId, Status, CreatedAt DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_knowledge_context_node_Kb_Uri' AND object_id = OBJECT_ID(N'dbo.ai_knowledge_context_node'))
    CREATE UNIQUE INDEX UX_ai_knowledge_context_node_Kb_Uri ON dbo.ai_knowledge_context_node(KnowledgeBaseId, Uri);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_code_repository_Name' AND object_id = OBJECT_ID(N'dbo.ai_code_repository'))
    CREATE UNIQUE INDEX UX_ai_code_repository_Name ON dbo.ai_code_repository(Name) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_code_repository_RootPath' AND object_id = OBJECT_ID(N'dbo.ai_code_repository'))
    CREATE UNIQUE INDEX UX_ai_code_repository_RootPath ON dbo.ai_code_repository(RootPath) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_code_project_Name' AND object_id = OBJECT_ID(N'dbo.ai_code_project'))
    CREATE UNIQUE INDEX UX_ai_code_project_Name ON dbo.ai_code_project(Name) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_code_project_RootPath' AND object_id = OBJECT_ID(N'dbo.ai_code_project'))
    CREATE UNIQUE INDEX UX_ai_code_project_RootPath ON dbo.ai_code_project(RootPath) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_code_repository_Project' AND object_id = OBJECT_ID(N'dbo.ai_code_repository'))
    CREATE INDEX IX_ai_code_repository_Project ON dbo.ai_code_repository(ProjectId, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_code_repo_run_Project_Repo_Role' AND object_id = OBJECT_ID(N'dbo.ai_code_repo_run'))
    CREATE UNIQUE INDEX UX_ai_code_repo_run_Project_Repo_Role ON dbo.ai_code_repo_run(ProjectId, RepositoryId, Role);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_code_repo_run_Project_Enabled' AND object_id = OBJECT_ID(N'dbo.ai_code_repo_run'))
    CREATE INDEX IX_ai_code_repo_run_Project_Enabled ON dbo.ai_code_repo_run(ProjectId, IsEnabled, Role);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_user_Username' AND object_id = OBJECT_ID(N'dbo.ai_user'))
    CREATE UNIQUE INDEX UX_ai_user_Username ON dbo.ai_user(Username);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_user_code_project_User_Project' AND object_id = OBJECT_ID(N'dbo.ai_user_code_project'))
    CREATE UNIQUE INDEX UX_ai_user_code_project_User_Project ON dbo.ai_user_code_project(UserId, CodeProjectId);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_user_code_project_Project' AND object_id = OBJECT_ID(N'dbo.ai_user_code_project'))
    CREATE INDEX IX_ai_user_code_project_Project ON dbo.ai_user_code_project(CodeProjectId, UserId);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_user_session_TokenHash' AND object_id = OBJECT_ID(N'dbo.ai_user_session'))
    CREATE UNIQUE INDEX UX_ai_user_session_TokenHash ON dbo.ai_user_session(TokenHash);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_chat_session_User_Updated' AND object_id = OBJECT_ID(N'dbo.ai_chat_session'))
    CREATE INDEX IX_ai_chat_session_User_Updated ON dbo.ai_chat_session(UserId, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_chat_session_User_Project_Sort' AND object_id = OBJECT_ID(N'dbo.ai_chat_session'))
    CREATE INDEX IX_ai_chat_session_User_Project_Sort ON dbo.ai_chat_session(UserId, CodeProjectId, SortOrder DESC, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_chat_session_User_Pinned_Priority' AND object_id = OBJECT_ID(N'dbo.ai_chat_session'))
    CREATE INDEX IX_ai_chat_session_User_Pinned_Priority ON dbo.ai_chat_session(UserId, IsPinned DESC, Priority, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_chat_proj_pref_User_Project' AND object_id = OBJECT_ID(N'dbo.ai_chat_proj_pref'))
    CREATE UNIQUE INDEX UX_ai_chat_proj_pref_User_Project ON dbo.ai_chat_proj_pref(UserId, CodeProjectId);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_chat_message_Session_Id' AND object_id = OBJECT_ID(N'dbo.ai_chat_message'))
    CREATE INDEX IX_ai_chat_message_Session_Id ON dbo.ai_chat_message(SessionId, Id);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_chat_debug_trace_User_Session_Expiry' AND object_id = OBJECT_ID(N'dbo.ai_chat_debug_trace'))
    CREATE INDEX IX_ai_chat_debug_trace_User_Session_Expiry ON dbo.ai_chat_debug_trace(UserId, SessionId, ExpiresAt DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_agent_run_User_Session_Created' AND object_id = OBJECT_ID(N'dbo.ai_agent_run'))
    CREATE INDEX IX_ai_agent_run_User_Session_Created ON dbo.ai_agent_run(UserId, SessionId, CreatedAt DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_agent_run_event_Run_Sequence' AND object_id = OBJECT_ID(N'dbo.ai_agent_run_event'))
    CREATE UNIQUE INDEX UX_ai_agent_run_event_Run_Sequence ON dbo.ai_agent_run_event(RunId, Sequence);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_memory_item_User_Scope_Status' AND object_id = OBJECT_ID(N'dbo.ai_memory_item'))
    CREATE INDEX IX_ai_memory_item_User_Scope_Status ON dbo.ai_memory_item(UserId, ScopeType, Status, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_memory_item_User_Project_Status' AND object_id = OBJECT_ID(N'dbo.ai_memory_item'))
    CREATE INDEX IX_ai_memory_item_User_Project_Status ON dbo.ai_memory_item(UserId, CodeProjectId, Status, IsPinned DESC, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_memory_observation_User_Project_Time' AND object_id = OBJECT_ID(N'dbo.ai_memory_observation'))
    CREATE INDEX IX_ai_memory_observation_User_Project_Time ON dbo.ai_memory_observation(UserId, CodeProjectId, CreatedAt DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_memory_observation_Session_Processed_Time' AND object_id = OBJECT_ID(N'dbo.ai_memory_observation'))
    CREATE INDEX IX_ai_memory_observation_Session_Processed_Time ON dbo.ai_memory_observation(SessionId, IsProcessed, CreatedAt) WHERE SessionId IS NOT NULL;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_memory_candidate_User_Status_Time' AND object_id = OBJECT_ID(N'dbo.ai_memory_candidate'))
    CREATE INDEX IX_ai_memory_candidate_User_Status_Time ON dbo.ai_memory_candidate(UserId, Status, CreatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_memory_candidate_User_Project_Status' AND object_id = OBJECT_ID(N'dbo.ai_memory_candidate'))
    CREATE INDEX IX_ai_memory_candidate_User_Project_Status ON dbo.ai_memory_candidate(UserId, CodeProjectId, Status, CreatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_usage_record_User_Time' AND object_id = OBJECT_ID(N'dbo.ai_usage_record'))
    CREATE INDEX IX_ai_usage_record_User_Time ON dbo.ai_usage_record(UserId, CreatedAt DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_usage_record_Provider_Time' AND object_id = OBJECT_ID(N'dbo.ai_usage_record'))
    CREATE INDEX IX_ai_usage_record_Provider_Time ON dbo.ai_usage_record(ProviderKind, ProviderId, CreatedAt DESC);
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_git_account_User_Provider_Username' AND object_id = OBJECT_ID(N'dbo.ai_git_account'))
    CREATE UNIQUE INDEX UX_ai_git_account_User_Provider_Username ON dbo.ai_git_account(UserId, Provider, Username) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_project_task_User_Project_WorkItem' AND object_id = OBJECT_ID(N'dbo.ai_project_task'))
    CREATE UNIQUE INDEX UX_ai_project_task_User_Project_WorkItem ON dbo.ai_project_task(UserId, CodeProjectId, WorkItemId) WHERE IsDeleted = 0 AND WorkItemId IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_project_task_User_Project_Updated' AND object_id = OBJECT_ID(N'dbo.ai_project_task'))
    CREATE INDEX IX_ai_project_task_User_Project_Updated ON dbo.ai_project_task(UserId, CodeProjectId, UpdatedAt DESC) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_git_account_User_Active' AND object_id = OBJECT_ID(N'dbo.ai_git_account'))
    CREATE INDEX IX_ai_git_account_User_Active ON dbo.ai_git_account(UserId, IsActive) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_git_account_OneActive' AND object_id = OBJECT_ID(N'dbo.ai_git_account'))
    CREATE UNIQUE INDEX UX_ai_git_account_OneActive ON dbo.ai_git_account(UserId) WHERE IsDeleted = 0 AND IsActive = 1;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_push_channel_Name' AND object_id = OBJECT_ID(N'dbo.ai_push_channel'))
    CREATE UNIQUE INDEX UX_ai_push_channel_Name ON dbo.ai_push_channel(Name) WHERE IsDeleted = 0;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_push_channel_Enabled' AND object_id = OBJECT_ID(N'dbo.ai_push_channel'))
    CREATE INDEX IX_ai_push_channel_Enabled ON dbo.ai_push_channel(IsEnabled, UpdatedAt DESC) WHERE IsDeleted = 0;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_push_channel_ActiveStreamIdentity' AND object_id = OBJECT_ID(N'dbo.ai_push_channel'))
    CREATE UNIQUE INDEX UX_ai_push_channel_ActiveStreamIdentity ON dbo.ai_push_channel(DingTalkRobotCode, StreamClientId) WHERE IsDeleted = 0 AND IsEnabled = 1 AND StreamEnabled = 1 AND DingTalkRobotCode IS NOT NULL AND StreamClientId IS NOT NULL;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_project_push_binding_Project_Channel_Trigger' AND object_id = OBJECT_ID(N'dbo.ai_project_push_binding'))
    CREATE UNIQUE INDEX UX_ai_project_push_binding_Project_Channel_Trigger ON dbo.ai_project_push_binding(ProjectId, PushChannelId, TriggerType) WHERE IsDeleted = 0;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_project_push_binding_Project_Enabled' AND object_id = OBJECT_ID(N'dbo.ai_project_push_binding'))
    CREATE INDEX IX_ai_project_push_binding_Project_Enabled ON dbo.ai_project_push_binding(ProjectId, TriggerType, IsEnabled) WHERE IsDeleted = 0;
""");
        statements.Add("""
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_push_outbox_DedupKey' AND object_id = OBJECT_ID(N'dbo.ai_push_outbox_message'))
    CREATE UNIQUE INDEX UX_ai_push_outbox_DedupKey ON dbo.ai_push_outbox_message(DedupKey);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_push_outbox_Status_Next' AND object_id = OBJECT_ID(N'dbo.ai_push_outbox_message'))
    CREATE INDEX IX_ai_push_outbox_Status_Next ON dbo.ai_push_outbox_message(Status, NextAttemptAt, CreatedAt);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_push_audit_Time' AND object_id = OBJECT_ID(N'dbo.ai_push_audit_log'))
    CREATE INDEX IX_ai_push_audit_Time ON dbo.ai_push_audit_log(OccurredAt DESC, PushChannelId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_ai_dingtalk_group_agent_session_SourceMessage' AND object_id = OBJECT_ID(N'dbo.ai_dingtalk_group_agent_session'))
    CREATE UNIQUE INDEX UX_ai_dingtalk_group_agent_session_SourceMessage ON dbo.ai_dingtalk_group_agent_session(SourceMessageId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ai_dingtalk_group_agent_session_Status' AND object_id = OBJECT_ID(N'dbo.ai_dingtalk_group_agent_session'))
    CREATE INDEX IX_ai_dingtalk_group_agent_session_Status ON dbo.ai_dingtalk_group_agent_session(Status, CreatedAt);
""");
        _db.Ado.ExecuteCommand(string.Join(Environment.NewLine, statements));
    }

    private void SeedProviders()
    {
        var seedRows = ModelProviderSeedData.Providers;
        var serviceTypes = seedRows.Select(x => x.ServiceType).Distinct().ToList();
        var existingRows = _db.Queryable<AiModelProvider>()
            .Where(x => serviceTypes.Contains(x.ServiceType) && !x.IsDeleted)
            .ToList();

        var existingMap = existingRows.ToDictionary(x => $"{x.ServiceType}:{x.ProviderCode}", StringComparer.OrdinalIgnoreCase);
        var inserts = new List<AiModelProvider>();
        var updates = new List<AiModelProvider>();
        var now = DateTime.UtcNow;

        foreach (var seed in seedRows)
        {
            if (!existingMap.TryGetValue($"{seed.ServiceType}:{seed.ProviderCode}", out var existing))
            {
                seed.CreatedAt = now;
                inserts.Add(seed);
                continue;
            }

            existing.ProviderName = seed.ProviderName;
            existing.BindingType = seed.BindingType;
            existing.BaseUrl = seed.BaseUrl;
            existing.AuthType = seed.AuthType;
            existing.ApiVersion = seed.ApiVersion;
            existing.IconKey = seed.IconKey;
            existing.DefaultModel = seed.DefaultModel;
            existing.DefaultDimension = seed.DefaultDimension;
            existing.DefaultVoice = seed.DefaultVoice;
            existing.CapabilitiesJson = seed.CapabilitiesJson;
            existing.SortOrder = seed.SortOrder;
            existing.IsEnabled = true;
            existing.UpdatedAt = now;
            updates.Add(existing);
        }

        if (inserts.Count > 0)
        {
            _db.Insertable(inserts).ExecuteCommand();
        }

        if (updates.Count > 0)
        {
            _db.Updateable(updates)
                .UpdateColumns(x => new
                {
                    x.ProviderName,
                    x.BindingType,
                    x.BaseUrl,
                    x.AuthType,
                    x.ApiVersion,
                    x.IconKey,
                    x.DefaultModel,
                    x.DefaultDimension,
                    x.DefaultVoice,
                    x.CapabilitiesJson,
                    x.SortOrder,
                    x.IsEnabled,
                    x.UpdatedAt
                })
                .ExecuteCommand();
        }

        _logger.LogInformation("Model provider CodeFirst seed completed. Inserted {InsertCount}, updated {UpdateCount}.", inserts.Count, updates.Count);
    }

    private void ExecuteIndexSql(string sql)
    {
        _db.Ado.ExecuteCommand(sql);
    }
}
