// vc-studio open 起 Studio 时用的配置文件：故意是空的。
// 底座的改动（@vc/kit 别名、桥接要的 loader、只听本机、webpack 缓存位置）由 open.ts 在同一个进程里直接设好；
// 用这个空文件顶掉工程目录里可能有的 remotion.config.ts（老工程的），免得它改掉这些设置。
export {};
