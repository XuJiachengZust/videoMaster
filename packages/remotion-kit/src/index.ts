// Remotion 入口：vc-render 用它打 bundle，Studio 也从这里启动。
import {registerRoot} from 'remotion';
import {RemotionRoot} from './Root.tsx';

registerRoot(RemotionRoot);
