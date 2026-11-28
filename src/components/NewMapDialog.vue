<script setup lang="ts">
import { ref } from 'vue'
import { useEditorStore } from '@/stores/editor'
import { listBuiltinTsx } from '@/game/builtin'

const emit = defineEmits<{ close: [] }>()
const store = useEditorStore()

const width = ref(100)
const height = ref(100)
const mapType = ref('skirmish')
const groundTsx = ref('terrain/Long Grass.tsx')
const errorText = ref('')

const terrainOptions = listBuiltinTsx().filter((t) => t.path.toLowerCase().startsWith('terrain/'))

async function create() {
  if (store.loading) return
  errorText.value = ''
  if (![width.value, height.value].every((value) => Number.isInteger(value) && value >= 10 && value <= 2000)) {
    errorText.value = '宽度和高度必须是 10～2000 之间的整数'
    return
  }
  if (store.dirty && !window.confirm('当前地图有未保存的修改，新建地图会丢弃这些修改。是否继续？')) return
  try {
    await store.newMap({
      width: width.value,
      height: height.value,
      groundTsx: groundTsx.value,
      mapType: mapType.value,
    })
    emit('close')
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}
</script>

<template>
  <div class="dialog-mask" @click.self="!store.loading && emit('close')">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="新建地图">
      <div class="dialog-header">新建地图</div>
      <div class="dialog-body">
        <p v-if="errorText" role="alert">{{ errorText }}</p>
        <div class="form-inline">
          <div class="form-row" style="flex: 1">
            <label for="new-map-width">宽度（格）</label>
            <input id="new-map-width" v-model.number="width" type="number" min="10" max="2000" step="1" />
          </div>
          <div class="form-row" style="flex: 1">
            <label for="new-map-height">高度（格）</label>
            <input id="new-map-height" v-model.number="height" type="number" min="10" max="2000" step="1" />
          </div>
        </div>
        <div class="form-row">
          <label>地图类型（写入 map_info）</label>
          <select v-model="mapType">
            <option value="skirmish">skirmish - 遭遇战</option>
            <option value="mission">mission - 任务</option>
            <option value="survival">survival - 生存</option>
            <option value="challenge">challenge - 挑战</option>
          </select>
        </div>
        <div class="form-row">
          <label>地面填充地块</label>
          <select v-model="groundTsx">
            <option v-for="t in terrainOptions" :key="t.path" :value="t.path">{{ t.def.name }}</option>
          </select>
          <span class="hint">自动创建 Ground / Items、Triggers（含 map_info）与 UnitObjects</span>
        </div>
      </div>
      <div class="dialog-footer">
        <button :disabled="store.loading" @click="emit('close')">取消</button>
        <button class="primary" :disabled="store.loading" @click="create">{{ store.loading ? '创建中…' : '创建' }}</button>
      </div>
    </div>
  </div>
</template>
