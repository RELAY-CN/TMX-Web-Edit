<script setup lang="ts">
import { computed } from 'vue'
import { getUnitPreview, useUnitPreviewImages } from '@/game/unitPreview'
import { tileSourceRect } from '@/tmx/images'
import type { TmxProperties } from '@/tmx/types'

const props = defineProps<{ properties: TmxProperties }>()
const { images, failedImages } = useUnitPreviewImages()
const preview = computed(() => getUnitPreview(props.properties))
const bitmap = computed(() => preview.value && images.value[preview.value.tileset.image])
const description = computed(() => {
  if (!preview.value) return '无预览'
  if (failedImages.value.includes(preview.value.tileset.image)) return '图片加载失败'
  if (!bitmap.value) return '图片加载中'
  return preview.value.teamMatches ? '单位预览' : '单位示意图（颜色不代表当前队伍）'
})
const imageStyle = computed(() => {
  if (!preview.value || !bitmap.value) return {}
  const rect = tileSourceRect(preview.value.tileset, preview.value.localId)
  const scale = 40 / Math.max(rect.w, rect.h)
  return {
    width: `${rect.w * scale}px`, height: `${rect.h * scale}px`,
    backgroundImage: `url("${bitmap.value.src}")`,
    backgroundPosition: `${-rect.x * scale}px ${-rect.y * scale}px`,
    backgroundSize: `${bitmap.value.width * scale}px ${bitmap.value.height * scale}px`,
  }
})
</script>

<template>
  <span class="unit-thumbnail" role="img" :aria-label="description" :title="description">
    <span v-if="bitmap" class="sprite" :style="imageStyle" />
    <span v-else class="placeholder">{{ description }}</span>
  </span>
</template>

<style scoped>
.unit-thumbnail {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  background: var(--bg);
  border-radius: 3px;
}
.sprite { display: block; image-rendering: pixelated; background-repeat: no-repeat; }
.placeholder { color: var(--text-dim); font-size: 10px; line-height: 1.2; text-align: center; }
</style>
