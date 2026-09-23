<template>
  <div class="song-unlock-manager">
    <n-alert title="免责声明" type="info">
      本功能仅作为测试使用，资源来自网络，若侵犯到您的权益，请及时联系我们删除
    </n-alert>
    <div ref="sortableRef" class="sortable-list">
      <n-card
        v-for="item in settingStore.songUnlockServer"
        :key="item.key"
        :content-style="{
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          padding: '16px',
        }"
        class="sortable-item"
      >
        <SvgIcon :depth="3" name="Menu" />
        <n-text class="name">{{ item.key }}</n-text>
        <n-button
          v-if="item.key === SongUnlockServer.LX"
          size="small"
          tertiary
          @click="showLxModal = true"
        >
          脚本管理
        </n-button>
        <n-switch v-model:value="item.enabled" :round="false" />
      </n-card>
    </div>

    <!-- 落雪音源脚本管理 -->
    <n-modal
      v-model:show="showLxModal"
      preset="card"
      title="落雪音源脚本"
      style="width: 640px; max-width: 90vw"
      :segment-content="{ padding: true }"
    >
      <n-space vertical>
        <n-text depth="3">
          粘贴落雪 (LX Music) 自定义音源脚本，或使用 URL 导入。激活后的脚本将参与解灰播放。
        </n-text>
        <n-list bordered>
          <n-list-item v-for="script in settingStore.lxMusicScripts" :key="script.id">
            <div class="script-item">
              <div class="script-info">
                <n-radio
                  :checked="settingStore.activeLxMusicApiId === script.id"
                  @update:checked="setActive(script.id)"
                >
                  <n-text class="script-name">{{ script.name }}</n-text>
                </n-radio>
                <n-text depth="3" class="script-meta">
                  导入于 {{ formatDate(script.createdAt) }} · {{ script.script.length }} 字符
                </n-text>
              </div>
              <n-space size="small">
                <n-button size="tiny" tertiary @click="removeScript(script.id)">删除</n-button>
              </n-space>
            </div>
          </n-list-item>
          <n-empty v-if="!settingStore.lxMusicScripts.length" description="暂无脚本" />
        </n-list>
        <n-input
          v-model:value="scriptName"
          size="small"
          placeholder="脚本名称（可选，默认取脚本注释中的 @name）"
        />
        <n-input
          v-model:value="scriptContent"
          type="textarea"
          placeholder="粘贴音源脚本内容"
          :autosize="{ minRows: 6, maxRows: 12 }"
          spellcheck="false"
        />
        <n-space align="center">
          <n-input
            v-model:value="scriptUrl"
            size="small"
            placeholder="或输入脚本 URL 导入"
            style="width: 260px"
          />
          <n-button size="small" :loading="importing" @click="importFromUrl">导入 URL</n-button>
          <n-button
            size="small"
            type="primary"
            :disabled="!scriptContent.trim()"
            @click="addScript(scriptContent)"
          >
            保存脚本
          </n-button>
        </n-space>
      </n-space>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { SongUnlockServer } from "@/core/player/SongManager";
import { parseScriptInfo } from "@/core/player/lx/LxMusicSourceRunner";
import { invalidateLxRunner } from "@/core/player/lx/lxMusicStrategy";
import { useSettingStore } from "@/stores";
import type { LxMusicScriptConfig } from "@/types/lxMusic";
import { useSortable } from "@vueuse/integrations/useSortable";
import dayjs from "dayjs";
import type { Options } from "sortablejs";

const settingStore = useSettingStore();

const sortableRef = ref<HTMLElement | null>(null);

// 拖拽
useSortable(sortableRef, settingStore.songUnlockServer, {
  animation: 150,
  handle: ".n-icon",
} as Options);

const showLxModal = ref(false);
const scriptName = ref("");
const scriptContent = ref("");
const scriptUrl = ref("");
const importing = ref(false);

const formatDate = (ts: number) => dayjs(ts).format("YYYY-MM-DD HH:mm");

/** 脚本变更后使执行器失效，下次解析时重建 */
const afterScriptsChange = () => {
  invalidateLxRunner();
};

/** 保存新脚本，首个脚本自动激活 */
const addScript = (content: string) => {
  const script = content.trim();
  if (!script) return;
  const info = parseScriptInfo(script);
  const item: LxMusicScriptConfig = {
    id: `lx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: scriptName.value.trim() || info.name,
    script,
    enabled: true,
    createdAt: Date.now(),
  };
  settingStore.lxMusicScripts.push(item);
  if (!settingStore.activeLxMusicApiId) {
    settingStore.activeLxMusicApiId = item.id;
  }
  scriptContent.value = "";
  scriptName.value = "";
  window.$message.success(`已保存音源「${item.name}」`);
  afterScriptsChange();
};

/** 从 URL 拉取脚本内容 */
const importFromUrl = async () => {
  const url = scriptUrl.value.trim();
  if (!url) {
    window.$message.warning("请输入脚本 URL");
    return;
  }
  importing.value = true;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (!text.trim()) throw new Error("内容为空");
    scriptContent.value = text;
    window.$message.success("脚本内容已填入，点击保存生效");
  } catch (e) {
    console.error("导入落雪音源脚本失败:", e);
    window.$message.error("导入失败，请检查 URL 或手动粘贴");
  } finally {
    importing.value = false;
  }
};

/** 设置激活脚本 */
const setActive = (id: string) => {
  settingStore.activeLxMusicApiId = id;
  afterScriptsChange();
};

/** 删除脚本 */
const removeScript = (id: string) => {
  settingStore.lxMusicScripts = settingStore.lxMusicScripts.filter((s) => s.id !== id);
  if (settingStore.activeLxMusicApiId === id) {
    settingStore.activeLxMusicApiId = settingStore.lxMusicScripts[0]?.id ?? null;
  }
  afterScriptsChange();
};
</script>

<style scoped lang="scss">
.sortable-list {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  .sortable-item {
    border-radius: 8px;
    .n-icon {
      font-size: 16px;
      cursor: move;
    }
    .name {
      font-size: 16px;
      line-height: normal;
      flex: 1;
    }
    .n-switch {
      margin-left: 0;
    }
  }
}
.script-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  .script-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    .script-name {
      font-size: 14px;
    }
    .script-meta {
      font-size: 12px;
    }
  }
}
</style>
