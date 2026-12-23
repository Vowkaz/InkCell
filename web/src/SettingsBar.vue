<script setup lang="ts">
import AccountButton from './AccountButton.vue'
import LangButton from './LangButton.vue'
import { t } from './lang.ts'
import ThemeButton from './ThemeButton.vue'
</script>

<template>
  <footer class="settings" :aria-label="t.settings">
    <AccountButton class="btn quiet" />
    <div><ThemeButton class="btn quiet" /><LangButton class="btn quiet" /></div>
  </footer>
</template>
