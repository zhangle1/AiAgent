using AiAgent.Backend.Dtos.ImageStudio;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Git;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.ImageStudio
{
    [DynamicApiController]
    [ApiDescriptionSettings("v1", KeepName = true)]
    [Route("api/v1/image-studio")]
    public sealed class ImageStudioAppService(IAuthService auth, IProjectAccessService access, IHttpContextAccessor context,
        CodeRepositoryGitService git, IDataProtectionProvider protection) : IDynamicApiController
    {
        [HttpPost("{project:long}/{repo:long}/{operation}")]
        public async Task<IActionResult> Execute([FromRoute] long project, [FromRoute] long repo, [FromRoute] string operation,
            [FromBody] DesignRequest request, CancellationToken ct)
        {
            var user = await auth.TryGetCurrentUserAsync(context.HttpContext!, ct);
            if(user == null || user.IsCustomer || !access.CanAccess(user,project) || (operation is "commit" or "push" && !user.CanCommitCode))
                return new StatusCodeResult(403);
            if(operation is not ("tree" or "refresh" or "file" or "watch" or "commit" or "push"))return new NotFoundResult();
            try
            {
                return new OkObjectResult(await git.DesignAsync(user,project,repo,operation,request,protection.CreateProtector("AiAgent.ImageStudio.Push.v1"),ct));
            }
            catch(InvalidOperationException e){return new BadRequestObjectResult(new {message=e.Message});}
            catch(IOException){return new BadRequestObjectResult(new {message="文件或工作区不可用，请刷新重试。"});}
        }
    }
}

namespace AiAgent.Backend.Services.Git
{
    public sealed partial class CodeRepositoryGitService
    {
        public async Task<object> DesignAsync(AuthenticatedUser user,long project,long repo,string op,DesignRequest request,IDataProtector tickets,CancellationToken ct)
        {
            var repository = _db.Queryable<AiCodeRepository>().First(x=>x.Id==repo && x.ProjectId==project && !x.IsDeleted)
                ?? throw new InvalidOperationException("代码库不属于当前项目。");
            if(_git is not GitWorkspaceService service)throw new InvalidOperationException("当前 Git 服务不支持图像设计。");
            var credential=op is "commit" or "push" or "refresh" ? await ResolveCredentialAsync(repository,ct) : null;
            return await service.DesignAsync($"repository:{repo}",repository.RootPath,user.Id,user.Username,op,request,tickets,ct,credential);
        }
    }
}
