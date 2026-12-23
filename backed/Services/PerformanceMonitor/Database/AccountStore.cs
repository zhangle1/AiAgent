namespace AiAgent.Backend.Services.PerformanceMonitor;
public sealed partial class Store
{
    public Account[] Users()
    {
        lock (gate)
        {
            using var reader = db.Ado.GetDataReader($"SELECT login,password_hash,user_role FROM {Prefix}users ORDER BY login");
            var accounts = new List<Account>();
            while (reader.Read()) accounts.Add(new(reader.GetString(0), reader.GetString(1), reader.GetString(2)));
            return accounts.ToArray();
        }
    }
    public void AddUser(Account a)
    {
        lock (gate) db.Ado.ExecuteCommand($"INSERT INTO {Prefix}users VALUES(@Login,@PasswordHash,@Role)", new { a.Login, a.PasswordHash, a.Role });
    }
    public void ChangePassword(string login, string hash)
    {
        lock (gate) db.Ado.ExecuteCommand($"UPDATE {Prefix}users SET password_hash=@hash WHERE login=@login", new { login, hash });
    }
    public string? PlatformName()
    {
        lock (gate) return db.Ado.SqlQuery<string>($"SELECT val FROM {Prefix}preferences WHERE setting_key='platform_name'").SingleOrDefault();
    }
    public void SavePlatformName(string name)
    {
        lock (gate) db.Ado.ExecuteCommand(sql ?
        """
        UPDATE dbo.gm_preferences SET val=@name WHERE setting_key='platform_name';
        IF @@ROWCOUNT=0 INSERT INTO dbo.gm_preferences VALUES('platform_name',@name);
        """ : "INSERT OR REPLACE INTO preferences VALUES('platform_name',@name)", new { name });
    }
    public int SamplingSeconds()
    {
        lock (gate) return db.Ado.GetInt($"SELECT COALESCE(MAX(val),5) FROM {Prefix}settings WHERE setting_key='sampling'");
    }
    public void SaveInterval(int seconds)
    {
        lock (gate) db.Ado.ExecuteCommand(sql ?
        """
        UPDATE dbo.gm_settings SET val=@seconds WHERE setting_key='sampling';
        IF @@ROWCOUNT=0 INSERT INTO dbo.gm_settings VALUES('sampling',@seconds);
        """ : "INSERT OR REPLACE INTO settings VALUES('sampling',@seconds)", new { seconds });
    }
}
