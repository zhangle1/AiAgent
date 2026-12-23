using AiAgent.Backend.Services.PerformanceMonitor;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public class OracleConnectionTests
{
    [Theory]
    [InlineData("12541", "监听器")]
    [InlineData("12514", "SERVICE_NAME")]
    [InlineData("12505", "SID")]
    [InlineData("01017", "密码")]
    [InlineData("01031", "权限")]
    [InlineData("12170", "超时")]
    public void NetworkWrapperReportsCauseWithoutConnectionDetails(string code, string hint)
    {
        var error = new Exception("ORA-50201: outer",
            new Exception("ORA-50201: nested",
                new Exception($"ORA-{code}: Password=private-value")));
        var message = DatabaseProbe.Failure(error);
        Assert.StartsWith("ORA-" + code, message);
        Assert.Contains(hint, message);
        Assert.DoesNotContain("private-value", message);
    }

    [Fact]
    public void NoCauseDoesNotClaimBadCredentials()
    {
        Assert.Contains("连接描述", DatabaseProbe.Failure(new Exception("ORA-50201: unknown")));
        Assert.Contains("监听器", DatabaseProbe.Failure(new Exception("ORA-50201: wrapped ORA-12541: refused")));
    }
}
