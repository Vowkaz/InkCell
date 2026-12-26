<script setup lang="ts">
import AccountButton from './AccountButton.vue'
import LangButton from './LangButton.vue'
import { t } from './lang.ts'
import MyAccount from './MyAccount.vue'
import NameButton from './NameButton.vue'
import { account, session, team } from './session.ts'
import ShareButton from './ShareButton.vue'
import TeamButton from './TeamButton.vue'
import ThemeButton from './ThemeButton.vue'
</script>

<template>
  <footer class="settings" :aria-label="t.settings">
    <template v-if="session && (!team || account)">
      <AccountButton class="btn quiet" />
      <ShareButton v-if="!team" />
      <TeamButton v-if="!team" />
      <a v-if="account?.admin" class="btn quiet" href="#team">{{ t.team.title }}</a>
    </template>
    <div><MyAccount v-if="account" :key="account.id" class="btn quiet mine" /><NameButton v-else-if="session && !team" class="btn quiet mine" /><ThemeButton class="btn quiet" /><LangButton class="btn quiet" /></div>
  </footer>
</template>
