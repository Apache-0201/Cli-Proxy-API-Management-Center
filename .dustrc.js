module.exports = {
  distDir: 'dist', // 构建产物（用于 distribute 的产物）所在的目录相对于仓库根目录的相对路径，必须是仓库根目录的子及以下的目录，生效于非微信小程序的应用，默认为 dist。
  npmClient: 'npm', // 依赖安装工具，支持 npm 和 yarn，默认为 npm。
  nodeVersion: 22, // 构建时的 node 版本，默认 10，可传值：12、14。
};
