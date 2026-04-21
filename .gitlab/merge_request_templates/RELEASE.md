#### 自动发布

<!-- openReleaseNotice -->

- [x] 发布确认通知
<!-- openReleaseCleanBranch -->
- [x] 合并后清理
<!-- postReleaseScripts -->
- 合并后执行脚本：
  <!-- openReleaseBuild -->
- [x] 合并后自动发布

<!--
说明：
 1. 发布确认通知开启后可自动生成 MR 描述，并在企业微信通知相关同学确认
 2. 合并后清理：会在 MR 合并后清除已合并分支
 3. 合并后执行脚本： 在 MR 合并后将会执行指定的 package.json scripts 中的脚本
 4. 合并后自动发布：项目在执行脚本执行成功后(若配置)会自动添加发布任务
 -->
