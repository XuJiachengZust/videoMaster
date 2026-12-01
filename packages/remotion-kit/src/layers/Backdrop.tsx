// 模糊铺底：把画面按 cover 画进一张 108×192 的小画布再放大，模糊在小画布上做。
// 直接对 1080×1920 的元素加 CSS blur 在无头浏览器里是软件渲染，横屏口播实测慢 2 倍多；同一段视频也不再解码两遍，
// 前景 <Video> 每出一帧就经 onVideoFrame 顺手画一份到小画布上。
import {Video} from '@remotion/media';
import type React from 'react';
import {useCallback, useEffect, useRef} from 'react';
import {AbsoluteFill, useDelayRender} from 'remotion';

const SMALL_W = 108;
const SMALL_H = 192;
const FILTER = 'blur(4px) brightness(0.55) saturate(1.15)';

export const BACKDROP_STYLE: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  // 放大一点，藏住模糊在边缘留下的暗边
  scale: '1.15',
};

export const drawCover = (canvas: HTMLCanvasElement | null, source: CanvasImageSource, width: number, height: number) => {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx || !width || !height) return;
  const scale = Math.max(canvas.width / width, canvas.height / height);
  const w = width * scale;
  const h = height * scale;
  ctx.filter = FILTER;
  ctx.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
};

type VideoProps = {
  url: string;
  width: number;
  height: number;
  muted?: boolean;
  trimBefore?: number;
  name?: string;
  // 前景视频的位置和大小
  style: React.CSSProperties;
};

export const VideoWithBackdrop: React.FC<VideoProps> = ({url, width, height, muted = false, trimBefore, name, style}) => {
  const backdrop = useRef<HTMLCanvasElement>(null);
  const onVideoFrame = useCallback(
    (frame: CanvasImageSource) => drawCover(backdrop.current, frame, width, height),
    [width, height],
  );
  return (
    <AbsoluteFill>
      <canvas ref={backdrop} width={SMALL_W} height={SMALL_H} style={BACKDROP_STYLE} />
      <Video
        name={name}
        src={url}
        muted={muted}
        trimBefore={trimBefore}
        objectFit="contain"
        onVideoFrame={onVideoFrame}
        style={{position: 'absolute', ...style}}
      />
    </AbsoluteFill>
  );
};

export const ImageBackdrop: React.FC<{url: string}> = ({url}) => {
  const backdrop = useRef<HTMLCanvasElement>(null);
  const {delayRender, continueRender, cancelRender} = useDelayRender();
  useEffect(() => {
    const handle = delayRender(`铺底图片 ${url}`);
    let done = false;
    const finish = () => {
      if (!done) continueRender(handle);
      done = true;
    };
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      drawCover(backdrop.current, img, img.naturalWidth, img.naturalHeight);
      finish();
    };
    img.onerror = () => cancelRender(new Error(`读不了图片 ${url}`));
    img.src = url;
    return () => {
      img.onload = null;
      img.onerror = null;
      finish();
    };
  }, [url, delayRender, continueRender, cancelRender]);
  return <canvas ref={backdrop} width={SMALL_W} height={SMALL_H} style={BACKDROP_STYLE} />;
};
