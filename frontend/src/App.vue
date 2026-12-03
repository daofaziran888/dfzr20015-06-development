<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">田间巡检记录助手</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">农技员在田间进行作物长势巡检、病虫害调查和农事记录，支持离线拍摄、GPS定位标记和恢复草稿，返回工作站后同步上传巡检成果。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "地块档案", path: "/plot" }, { label: "田间巡检", path: "/inspection" }, { label: "阶段复核", path: "/stage_review" }, { label: "病虫害记录", path: "/pest" }, { label: "植保措施", path: "/treatment" }, { label: "施肥管理", path: "/fertilizer" }, { label: "灌溉记录", path: "/irrigation" }, { label: "生长监测", path: "/growth" }, { label: "播种记录", path: "/sowing" }, { label: "土壤检测", path: "/soil" }, { label: "收割测产", path: "/harvest" }, { label: "离线草稿", path: "/draft" }, { label: "同步队列", path: "/sync_queue" }, { label: "设备管理", path: "/equipment" }, { label: "任务派发", path: "/task_assign" }, { label: "GPS标点", path: "/marker" }, { label: "影像相册", path: "/photo_album" }, { label: "总结报告", path: "/report" }, { label: "离线缓存", path: "/offline_cache" }]
</script>
