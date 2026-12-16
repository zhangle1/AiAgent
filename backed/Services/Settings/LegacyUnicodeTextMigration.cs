namespace AiAgent.Backend.Services.Settings;

internal static class LegacyUnicodeTextMigration
{
    internal const string Sql = """
        DECLARE @targets table (TableName sysname NOT NULL, ColumnName sysname NOT NULL);
        INSERT INTO @targets VALUES
            (N'ai_agent_run', N'ModelId'),
            (N'ai_canvas_delivery', N'SenderNote'),
            (N'ai_chat_session', N'Title'),
            (N'ai_code_change_set', N'Title'),
            (N'ai_code_change_set', N'CommitMessage'),
            (N'ai_code_change_set', N'ApprovalComment'),
            (N'ai_code_change_set_repository', N'RepositoryName'),
            (N'ai_code_change_set_repository', N'DisplayName'),
            (N'ai_code_change_set_repository', N'Branch'),
            (N'ai_code_project', N'AutoUpdResult'),
            (N'ai_code_repo_run', N'EntryPath'),
            (N'ai_code_repo_run', N'RunScript'),
            (N'ai_code_repo_run', N'TestScript'),
            (N'ai_code_repo_run', N'HealthPath'),
            (N'ai_code_repository', N'Name'),
            (N'ai_code_repository', N'DisplayName'),
            (N'ai_code_repository', N'RootPath'),
            (N'ai_code_repository', N'Description'),
            (N'ai_code_repository_file', N'RelativePath'),
            (N'ai_dingtalk_group_agent_session', N'SenderName'),
            (N'ai_git_account', N'DisplayName'),
            (N'ai_git_account', N'Username'),
            (N'ai_git_account', N'Email'),
            (N'ai_knowledge_artifact', N'Model'),
            (N'ai_knowledge_base', N'Name'),
            (N'ai_knowledge_base', N'DisplayName'),
            (N'ai_knowledge_base', N'Description'),
            (N'ai_knowledge_chunk', N'Title'),
            (N'ai_knowledge_context_node', N'Name'),
            (N'ai_knowledge_context_node', N'ContentPath'),
            (N'ai_knowledge_directory', N'Name'),
            (N'ai_knowledge_document', N'FileName'),
            (N'ai_knowledge_document', N'OriginalFileName'),
            (N'ai_knowledge_document', N'StoragePath'),
            (N'ai_knowledge_document', N'ErrorMessage'),
            (N'ai_knowledge_index_version', N'EmbeddingModelId'),
            (N'ai_knowledge_index_version', N'EmbeddingModel'),
            (N'ai_knowledge_index_version', N'StoragePath'),
            (N'ai_knowledge_index_version', N'ErrorMessage'),
            (N'ai_knowledge_job', N'Message'),
            (N'ai_knowledge_job', N'ErrorMessage'),
            (N'ai_knowledge_parsed_document', N'ContentPath'),
            (N'ai_memory_candidate', N'Title'),
            (N'ai_memory_candidate', N'ReviewNote'),
            (N'ai_memory_item', N'Title'),
            (N'ai_model', N'ModelName'),
            (N'ai_model', N'ModelId'),
            (N'ai_model', N'Remark'),
            (N'ai_model_diagnostic_run', N'ModelCode'),
            (N'ai_model_diagnostic_run', N'Message'),
            (N'ai_model_profile', N'ProfileName'),
            (N'ai_model_profile', N'ProviderName'),
            (N'ai_model_profile', N'BaseUrl'),
            (N'ai_model_profile', N'ProxyUrl'),
            (N'ai_model_profile', N'Remark'),
            (N'ai_model_provider', N'ProviderName'),
            (N'ai_model_provider', N'BaseUrl'),
            (N'ai_model_provider', N'DefaultModel'),
            (N'ai_model_provider', N'DefaultVoice'),
            (N'ai_model_provider', N'Remark'),
            (N'ai_project_markdown_document', N'DisplayName'),
            (N'ai_project_markdown_document', N'DirectoryPath'),
            (N'ai_project_markdown_document', N'OriginalFileName'),
            (N'ai_project_task', N'WorkItemType'),
            (N'ai_project_task', N'Title'),
            (N'ai_project_task', N'Creator'),
            (N'ai_project_task', N'Assignee'),
            (N'ai_project_task', N'Collaborators'),
            (N'ai_project_task', N'Labels'),
            (N'ai_project_task', N'ExternalUrl'),
            (N'ai_prompt_template', N'Name'),
            (N'ai_prompt_template', N'Description'),
            (N'ai_push_channel', N'Name'),
            (N'ai_setting_snapshot', N'Remark'),
            (N'ai_usage_record', N'ModelId'),
            (N'ai_usage_record', N'ModelName'),
            (N'ai_user', N'Username'),
            (N'ai_user', N'Alias'),
            (N'ai_work_canvas', N'Name'),
            (N'ai_work_canvas_collaboration_event', N'NodeTitle'),
            (N'ai_work_canvas_collaboration_event', N'AnnouncementText'),
            (N'ai_work_canvas_collaboration_event', N'AnnouncementAuthor'),
            (N'ai_work_canvas_collaboration_event', N'MaterialsAuthor'),
            (N'ai_work_canvas_edge', N'Label'),
            (N'ai_work_canvas_node', N'TitleOverride'),
            (N'ai_work_canvas_run_node', N'ModelId'),
            (N'ai_work_canvas_run_node', N'Error');

        IF NOT EXISTS (
            SELECT 1 FROM @targets x
            JOIN sys.tables t ON t.schema_id=SCHEMA_ID(N'dbo') AND t.name=x.TableName
            JOIN sys.columns c ON c.object_id=t.object_id AND c.name=x.ColumnName
            WHERE c.system_type_id=TYPE_ID(N'varchar')
        ) RETURN;

        SET ANSI_NULLS ON;
        SET ANSI_PADDING ON;
        SET ANSI_WARNINGS ON;
        SET ARITHABORT ON;
        SET CONCAT_NULL_YIELDS_NULL ON;
        SET QUOTED_IDENTIFIER ON;
        SET NUMERIC_ROUNDABORT OFF;

        BEGIN TRY
            BEGIN TRANSACTION;
            DECLARE @lockResult int;
            EXEC @lockResult = sys.sp_getapplock
                @Resource=N'AiAgent legacy Unicode text fields', @LockMode=N'Exclusive', @LockTimeout=5000;
            IF @lockResult < 0 THROW 51010, 'Could not acquire the Unicode text migration lock.', 1;

            DECLARE @columns table (
                ObjectId int, ColumnId int, TableName sysname, ColumnName sysname,
                MaxLength smallint, IsNullable bit, CollationName sysname
            );
            INSERT INTO @columns
            SELECT t.object_id,c.column_id,t.name,c.name,c.max_length,c.is_nullable,c.collation_name
            FROM @targets x
            JOIN sys.tables t ON t.schema_id=SCHEMA_ID(N'dbo') AND t.name=x.TableName
            JOIN sys.columns c ON c.object_id=t.object_id AND c.name=x.ColumnName
            WHERE c.system_type_id=TYPE_ID(N'varchar');

            IF EXISTS (SELECT 1 FROM @columns WHERE MaxLength > 4000)
                THROW 51011, 'A legacy text column exceeds the nvarchar length limit.', 1;

            DECLARE @indexes table (
                ObjectId int, IndexId int, TableName sysname, IndexName sysname,
                FilegroupName sysname, IsUnique bit, FilterDefinition nvarchar(max), DropSql nvarchar(max), CreateSql nvarchar(max)
            );
            INSERT INTO @indexes (ObjectId,IndexId,TableName,IndexName,FilegroupName,IsUnique,FilterDefinition)
            SELECT DISTINCT i.object_id,i.index_id,c.TableName,i.name,ds.name,i.is_unique,i.filter_definition
            FROM @columns c
            JOIN sys.index_columns k ON k.object_id=c.ObjectId AND k.column_id=c.ColumnId
            JOIN sys.indexes i ON i.object_id=k.object_id AND i.index_id=k.index_id
            LEFT JOIN sys.data_spaces ds ON ds.data_space_id=i.data_space_id
            WHERE i.index_id>0 AND (k.key_ordinal>0 OR k.is_included_column=1);

            -- A clustered key, constraint or custom index needs its own migration so its behavior is preserved.
            IF EXISTS (
                SELECT 1 FROM @indexes x
                JOIN sys.indexes i ON i.object_id=x.ObjectId AND i.index_id=x.IndexId
                JOIN sys.stats s ON s.object_id=i.object_id AND s.stats_id=i.index_id
                JOIN sys.partitions p ON p.object_id=i.object_id AND p.index_id=i.index_id
                LEFT JOIN sys.filegroups f ON f.data_space_id=i.data_space_id
                WHERE i.type<>2 OR i.is_primary_key=1 OR i.is_unique_constraint=1
                   OR i.is_disabled=1 OR i.is_hypothetical=1 OR i.fill_factor<>0 OR i.is_padded=1
                   OR i.ignore_dup_key=1 OR i.allow_row_locks=0 OR i.allow_page_locks=0
                   OR s.no_recompute=1 OR s.is_incremental=1 OR p.partition_number<>1 OR p.data_compression<>0
                   OR f.data_space_id IS NULL OR (i.has_filter=1 AND x.FilterDefinition IS NULL)
            ) THROW 51012, 'A legacy text column has an unsupported index dependency.', 1;

            DECLARE @keyLimit int = CASE WHEN CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) >= 13 THEN 1700 ELSE 900 END;
            IF EXISTS (
                SELECT 1 FROM @indexes i
                JOIN sys.index_columns k ON k.object_id=i.ObjectId AND k.index_id=i.IndexId AND k.key_ordinal>0
                JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
                LEFT JOIN @columns x ON x.ObjectId=c.object_id AND x.ColumnId=c.column_id
                GROUP BY i.ObjectId,i.IndexId
                HAVING SUM(CASE WHEN x.ColumnId IS NULL THEN CONVERT(int,c.max_length)
                                ELSE CONVERT(int,c.max_length)*2 END) > @keyLimit
            ) THROW 51013, 'A Unicode conversion would exceed the SQL Server index key limit.', 1;

            UPDATE i SET DropSql=N'DROP INDEX '+QUOTENAME(IndexName)+N' ON dbo.'+QUOTENAME(TableName)+N';',
                CreateSql=N'CREATE '+CASE IsUnique WHEN 1 THEN N'UNIQUE ' ELSE N'' END
                    +N'NONCLUSTERED INDEX '+QUOTENAME(IndexName)+N' ON dbo.'+QUOTENAME(TableName)
                    +N' ('+keys.Definition+N')'
                    +CASE WHEN includes.Definition IS NULL THEN N'' ELSE N' INCLUDE ('+includes.Definition+N')' END
                    +CASE WHEN FilterDefinition IS NULL THEN N'' ELSE N' WHERE '+FilterDefinition END
                    +N' ON '+QUOTENAME(FilegroupName)+N';'
            FROM @indexes i
            CROSS APPLY (SELECT STUFF((
                SELECT N', '+QUOTENAME(c.name)+CASE k.is_descending_key WHEN 1 THEN N' DESC' ELSE N' ASC' END
                FROM sys.index_columns k JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
                WHERE k.object_id=i.ObjectId AND k.index_id=i.IndexId AND k.key_ordinal>0
                ORDER BY k.key_ordinal FOR XML PATH(''),TYPE
            ).value('.','nvarchar(max)'),1,2,N'') AS Definition) keys
            CROSS APPLY (SELECT STUFF((
                SELECT N', '+QUOTENAME(c.name)
                FROM sys.index_columns k JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
                WHERE k.object_id=i.ObjectId AND k.index_id=i.IndexId AND k.is_included_column=1
                ORDER BY k.index_column_id FOR XML PATH(''),TYPE
            ).value('.','nvarchar(max)'),1,2,N'') AS Definition) includes;

            DECLARE @drop nvarchar(max) = (SELECT DropSql AS [text()] FROM @indexes ORDER BY TableName,IndexName
                FOR XML PATH(''),TYPE).value('.','nvarchar(max)');
            DECLARE @alter nvarchar(max) = (
                SELECT N'ALTER TABLE dbo.'+QUOTENAME(TableName)+N' ALTER COLUMN '+QUOTENAME(ColumnName)
                     +N' nvarchar('+CASE WHEN MaxLength=-1 THEN N'max' ELSE CONVERT(nvarchar(5),MaxLength) END
                     +N') COLLATE '+CollationName+CASE IsNullable WHEN 1 THEN N' NULL;' ELSE N' NOT NULL;' END
                FROM @columns ORDER BY TableName,ColumnId
                FOR XML PATH(''),TYPE
            ).value('.','nvarchar(max)');
            DECLARE @create nvarchar(max) = (SELECT CreateSql AS [text()] FROM @indexes ORDER BY TableName,IndexName
                FOR XML PATH(''),TYPE).value('.','nvarchar(max)');

            IF @drop<>N'' EXEC sys.sp_executesql @drop;
            IF @alter<>N'' EXEC sys.sp_executesql @alter;
            IF @create<>N'' EXEC sys.sp_executesql @create;
            COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
            IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
            THROW;
        END CATCH;
        """;
}
