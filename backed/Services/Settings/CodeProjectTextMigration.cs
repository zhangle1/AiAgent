namespace AiAgent.Backend.Services.Settings;

internal static class CodeProjectTextMigration
{
    internal const string Sql = """
        IF NOT EXISTS (
            SELECT 1 FROM sys.columns
            WHERE object_id = OBJECT_ID(N'dbo.ai_code_project', N'U')
              AND name IN (N'Name', N'DisplayName', N'RootPath', N'Description')
              AND system_type_id = TYPE_ID(N'varchar')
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
                @Resource = N'ai_code_project Unicode fields', @LockMode = N'Exclusive', @LockTimeout = 5000;
            IF @lockResult < 0 THROW 51000, 'Could not acquire the project schema migration lock.', 1;

            DECLARE @tableId int = OBJECT_ID(N'dbo.ai_code_project', N'U');
            DECLARE @columns table (
                Name sysname NOT NULL, MaxLength smallint NOT NULL, IsNullable bit NOT NULL, CollationName sysname NOT NULL
            );
            INSERT INTO @columns
            SELECT c.name, c.max_length, c.is_nullable, c.collation_name
            FROM sys.columns c
            WHERE c.object_id = @tableId
              AND c.name IN (N'Name', N'DisplayName', N'RootPath', N'Description')
              AND c.system_type_id = TYPE_ID(N'varchar');

            IF EXISTS (
                SELECT 1 FROM @columns
                WHERE MaxLength <> CASE Name WHEN N'Name' THEN 128 WHEN N'DisplayName' THEN 256
                                           WHEN N'RootPath' THEN 512 WHEN N'Description' THEN 1024 END
            ) THROW 51001, 'Unexpected legacy project text column length.', 1;

            DECLARE @nameIndexFilegroup sysname, @pathIndexFilegroup sysname;
            SELECT @nameIndexFilegroup = d.name
            FROM sys.indexes i JOIN sys.data_spaces d ON i.data_space_id = d.data_space_id
            WHERE i.object_id = @tableId AND i.name = N'UX_ai_code_project_Name'
              AND EXISTS (SELECT 1 FROM @columns WHERE Name = N'Name');
            SELECT @pathIndexFilegroup = d.name
            FROM sys.indexes i JOIN sys.data_spaces d ON i.data_space_id = d.data_space_id
            WHERE i.object_id = @tableId AND i.name = N'UX_ai_code_project_RootPath'
              AND EXISTS (SELECT 1 FROM @columns WHERE Name = N'RootPath');

            IF @nameIndexFilegroup IS NOT NULL DROP INDEX UX_ai_code_project_Name ON dbo.ai_code_project;
            IF @pathIndexFilegroup IS NOT NULL DROP INDEX UX_ai_code_project_RootPath ON dbo.ai_code_project;

            -- Preserve the comparison semantics of existing project identifiers and paths.
            DECLARE @alterSql nvarchar(max) = (
                SELECT N'ALTER TABLE dbo.ai_code_project ALTER COLUMN ' + QUOTENAME(Name)
                     + N' nvarchar(' + CONVERT(nvarchar(5), MaxLength) + N') COLLATE '
                     + CollationName + CASE IsNullable WHEN 1 THEN N' NULL;' ELSE N' NOT NULL;' END
                FROM @columns
                ORDER BY Name
                FOR XML PATH(''), TYPE
            ).value('.', 'nvarchar(max)');
            IF @alterSql <> N'' EXEC sys.sp_executesql @alterSql;

            IF @nameIndexFilegroup IS NOT NULL
            BEGIN
                DECLARE @createName nvarchar(max) =
                    N'CREATE UNIQUE INDEX UX_ai_code_project_Name ON dbo.ai_code_project(Name) WHERE IsDeleted = 0 ON '
                    + QUOTENAME(@nameIndexFilegroup);
                EXEC sys.sp_executesql @createName;
            END;
            IF @pathIndexFilegroup IS NOT NULL
            BEGIN
                DECLARE @createPath nvarchar(max) =
                    N'CREATE UNIQUE INDEX UX_ai_code_project_RootPath ON dbo.ai_code_project(RootPath) WHERE IsDeleted = 0 ON '
                    + QUOTENAME(@pathIndexFilegroup);
                EXEC sys.sp_executesql @createPath;
            END;

            COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
            IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
            THROW;
        END CATCH;
        """;
}
