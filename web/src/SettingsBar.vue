<script setup lang="ts">
import AccountButton from './AccountButton.vue'
import LangButton from './LangButton.vue'
import { t } from './lang.ts'
import NameButton from './NameButton.vue'
import ShareButton from './ShareButton.vue'
import ThemeButton from './ThemeButton.vue'
</script>

<template>
  <footer class="settings" :aria-label="t.settings">
    <AccountButton class="btn quiet" />
    <ShareButton />
    <div><NameButton class="btn quiet mine" /><ThemeButton class="btn quiet" /><LangButton class="btn quiet" /></div>
  </footer>
</template>
