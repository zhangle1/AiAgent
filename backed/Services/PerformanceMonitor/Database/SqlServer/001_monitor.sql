-- Only the platform tables in the configured monitoring database.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
DECLARE @lock int;
EXEC @lock = sys.sp_getapplock @Resource=N'guanmai-schema-v1', @LockMode='Exclusive', @LockTimeout=10000;
IF @lock < 0 THROW 50001, 'Unable to lock monitor schema', 1;
IF OBJECT_ID(N'dbo.gm_targets','U') IS NULL
 CREATE TABLE dbo.gm_targets(id varchar(64) PRIMARY KEY, config nvarchar(max) NOT NULL, secret nvarchar(max) NOT NULL);
IF OBJECT_ID(N'dbo.gm_samples','U') IS NULL
 CREATE TABLE dbo.gm_samples(id varchar(64), t bigint, summary nvarchar(max), payload varbinary(max), PRIMARY KEY(id,t));
IF OBJECT_ID(N'dbo.gm_hosts','U') IS NULL
 CREATE TABLE dbo.gm_hosts(id nvarchar(64) COLLATE Latin1_General_100_BIN2, t bigint, received bigint, payload nvarchar(max), PRIMARY KEY(id,t));
IF OBJECT_ID(N'dbo.gm_incidents','U') IS NULL
BEGIN
 CREATE TABLE dbo.gm_incidents(id varchar(64), k nvarchar(128), [start] bigint, ended bigint, payload nvarchar(max), PRIMARY KEY(id,k,[start]));
 CREATE INDEX recent ON dbo.gm_incidents(id,ended);
END;
IF OBJECT_ID(N'dbo.gm_minutes','U') IS NULL
 CREATE TABLE dbo.gm_minutes(id varchar(64), t bigint, active int, slow int, blocked int, longest int, samples int, gaps int, PRIMARY KEY(id,t));
IF OBJECT_ID(N'dbo.gm_audit','U') IS NULL
 CREATE TABLE dbo.gm_audit(t bigint, action nvarchar(max), ip nvarchar(80));
IF OBJECT_ID(N'dbo.gm_logs','U') IS NULL
BEGIN
 CREATE TABLE dbo.gm_logs(digest char(64) PRIMARY KEY, source nvarchar(64) COLLATE Latin1_General_100_BIN2, t bigint, payload nvarchar(max));
 CREATE INDEX gm_logs_by_source ON dbo.gm_logs(source,t);
END;
IF OBJECT_ID(N'dbo.gm_users','U') IS NULL
 CREATE TABLE dbo.gm_users(login nvarchar(64) PRIMARY KEY,password_hash varchar(512) NOT NULL,user_role varchar(16) NOT NULL);
IF OBJECT_ID(N'dbo.gm_settings','U') IS NULL
 CREATE TABLE dbo.gm_settings(setting_key varchar(64) PRIMARY KEY,val int NOT NULL);
IF OBJECT_ID(N'dbo.gm_preferences','U') IS NULL
 CREATE TABLE dbo.gm_preferences(setting_key varchar(64) PRIMARY KEY,val nvarchar(128) NOT NULL);
COMMIT;
