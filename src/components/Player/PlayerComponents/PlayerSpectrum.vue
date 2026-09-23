<template>
  <div :style="{ opacity: show ? '0.6' : '0.1' }" class="player-spectrum">
    <canvas ref="canvasRef" :style="{ height: height + 'px' }" class="spectrum-line" />
  </div>
</template>

<script setup lang="ts">
import { usePlayerController } from "@/core/player/PlayerController";

const props = defineProps<{
  show: boolean;
  height?: number;
  radius?: number;
  color?: string;
}>();

const player = usePlayerController();

// canvas
const canvasRef = ref<HTMLCanvasElement | null>(null);
const isKeepDrawing = ref<boolean>(true);

/**
 * 绘制音乐频谱图
 */
const drawSpectrum = () => {
  // 窗口隐藏/最小化时跳过绘制（外层 useRafFn 循环空转近乎零成本）：
  // 主进程开启了 disable-renderer-backgrounding，不自行门控则后台照样满帧燃烧
  if (document.hidden) return;
  const spectrumData = player.getSpectrumData();

  if (!spectrumData) return;
  if (!isKeepDrawing.value || !canvasRef.value) return;
  // 数据不足（如 analyser 未就绪）时跳过绘制
  if (spectrumData.length <= 10) return;
  // 设置画布宽度，最大为 1600
  const canvasWidth = document.body.clientWidth >= 1600 ? 1600 : document.body.clientWidth;
  // 设置画布高度
  const canvasHeight = props.height || 80;
  // 仅在尺寸真的变化时写入 canvas 宽高：每帧赋值会重建绘制缓冲区并重置上下文状态
  if (canvasRef.value.width !== canvasWidth || canvasRef.value.height !== canvasHeight) {
    canvasRef.value.width = canvasWidth;
    canvasRef.value.height = canvasHeight;
  }
  // 获取2D上下文
  const ctx: CanvasRenderingContext2D | null = canvasRef.value.getContext("2d");
  // 频谱数量（等价于原 Array.from(data).slice(10) 的长度推导）
  const numBars = (spectrumData.length - 10) / 2.5;
  // 圆角半径
  const cornerRadius = props.radius || 2.5;
  // 柱形宽度
  const barWidth = canvasWidth / numBars / 2;
  if (!ctx) return;
  // 清除画布
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  // 设置柱形颜色，如果未设置则使用默认颜色（与具体柱子无关，提到循环外每帧只设一次）
  ctx.fillStyle = props.color || "#efefef";
  // 遍历音频频谱数据
  for (let i = 0; i < numBars; i++) {
    // 计算柱形高度（直读共享频谱缓冲并按下标跳过前 10 项，免每帧 Array.from+slice 双重拷贝）
    const barHeight = (spectrumData[i + 10] / 255) * canvasHeight;
    // 计算柱形的 x 和 y 坐标
    const x1 = i * barWidth + canvasWidth / 2;
    const x2 = canvasWidth / 2 - (i + 1) * barWidth;
    const y = canvasHeight - barHeight;
    // 设置柱形颜色，如果未设置则使用默认颜色
    ctx.fillStyle = props.color || "#efefef";
    // 检查柱形高度是否大于0，避免绘制高度为0的柱形
    if (barHeight > 0) {
      // 调用绘制圆角矩形的函数
      roundRect(ctx, x1, y, barWidth - 3, barHeight, cornerRadius);
      roundRect(ctx, x2, y, barWidth - 3, barHeight, cornerRadius);
    }
  }
};

/**
 * 绘制圆角矩形
 * @param {CanvasRenderingContext2D} ctx - 2D上下文
 * @param {number} x - 矩形左上角 x 坐标
 * @param {number} y - 矩形左上角 y 坐标
 * @param {number} width - 矩形宽度
 * @param {number} height - 矩形高度
 * @param {number} radius - 圆角半径
 */
const roundRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) => {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
};

// 开始绘制频谱
const { pause: pauseDraw, resume: resumeDraw } = useRafFn(
  () => {
    drawSpectrum();
  },
  { immediate: false },
);

onMounted(() => {
  isKeepDrawing.value = true;
  resumeDraw();
});

onBeforeUnmount(() => {
  isKeepDrawing.value = false;
  pauseDraw();
});
</script>

<style lang="scss" scoped>
.player-spectrum {
  position: fixed;
  left: 0;
  bottom: 0;
  width: 100%;
  display: flex;
  flex-direction: row;
  justify-content: center;
  opacity: 0.6;
  z-index: -1;
  pointer-events: none;
  transition: opacity 0.3s;
  mask: linear-gradient(
    90deg,
    hsla(0, 0%, 100%, 0) 0,
    hsla(0, 0%, 100%, 0.6) 10%,
    #fff 15%,
    #fff 85%,
    hsla(0, 0%, 100%, 0.6) 90%,
    hsla(0, 0%, 100%, 0)
  );
  -webkit-mask: linear-gradient(
    90deg,
    hsla(0, 0%, 100%, 0) 0,
    hsla(0, 0%, 100%, 0.6) 10%,
    #fff 15%,
    #fff 85%,
    hsla(0, 0%, 100%, 0.6) 90%,
    hsla(0, 0%, 100%, 0)
  );
  .spectrum-line {
    mask: linear-gradient(
      90deg,
      hsla(0, 0%, 100%, 0) 0,
      hsla(0, 0%, 100%, 0.6) 5%,
      #fff 10%,
      #fff 90%,
      hsla(0, 0%, 100%, 0.6) 95%,
      hsla(0, 0%, 100%, 0)
    );
    -webkit-mask: linear-gradient(
      90deg,
      hsla(0, 0%, 100%, 0) 0,
      hsla(0, 0%, 100%, 0.6) 5%,
      #fff 10%,
      #fff 90%,
      hsla(0, 0%, 100%, 0.6) 95%,
      hsla(0, 0%, 100%, 0)
    );
  }
}
</style>
