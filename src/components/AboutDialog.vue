<script setup lang="ts">
import { onMounted, ref } from 'vue'

const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const repo = 'https://github.com/RELAY-CN/TMX-Web-Edit'
onMounted(() => dialog.value?.showModal())
</script>

<template>
  <dialog ref="dialog" class="dialog" role="dialog" aria-labelledby="about-title" @close="emit('close')">
    <div id="about-title" class="dialog-header">关于 TMX Web Edit</div>
    <div class="dialog-body">
      <p>铁锈战争网页版地图编辑器。在浏览器本地绘制地形、摆放单位、编辑触发器并保存 TMX 地图。</p>
      <dl>
        <dt>制作团队</dt>
        <dd><a href="https://github.com/RELAY-CN" target="_blank" rel="noopener noreferrer">RELAY-CN</a></dd>
        <dt>制作人</dt>
        <dd><a href="https://github.com/deng-rui" target="_blank" rel="noopener noreferrer">deng-rui</a></dd>
        <dt>项目源码</dt>
        <dd><a :href="repo" target="_blank" rel="noopener noreferrer">TMX-Web-Edit</a></dd>
        <dt>代码许可</dt>
        <dd><a :href="repo + '/blob/main/LICENSE'" target="_blank" rel="noopener noreferrer">Apache License 2.0</a></dd>
      </dl>
      <p class="note">Rusted Warfare 的名称和游戏素材归各自权利人所有。</p>
    </div>
    <div class="dialog-footer">
      <button class="primary" autofocus @click="dialog?.close()">关闭</button>
    </div>
  </dialog>
</template>

<style scoped>
dialog { padding: 0; width: min(420px, 100% - 24px); color: var(--text); }
dialog:not([open]) { display: none; }
dialog::backdrop { background: rgb(0 0 0 / 55%); }
p { margin: 0; line-height: 1.7; }
dl { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 4px 22px; }
dd { margin: 0; }
dt, .note { color: var(--text-dim); }
a { color: var(--accent); display: inline-block; line-height: 2; text-underline-offset: 3px; }
@media (pointer: coarse) {
  a, button { min-height: 44px; line-height: 44px; }
}
</style>
