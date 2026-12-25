<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Book from './Book.vue'
import Enter from './Enter.vue'
import Home from './Home.vue'
import { t } from './lang.ts'
import { guest } from './login.ts'
import { myName, naming } from './me.ts'
import NameDialog from './NameDialog.vue'
import { account, loadSession, session, sessionError, team } from './session.ts'
import SettingsBar from './SettingsBar.vue'
import Team from './Team.vue'

const hash = ref(location.hash)
const id = computed(() => Number(/^#book-(\d+)$/.exec(hash.value)?.[1] ?? 0))
const invite = computed(() => /^#invite-([\w-]+)$/.exec(hash.value)?.[1] ?? '')
const link = computed(() => /^#link-([\w-]+)$/.exec(hash.value)?.[1] ?? '')
const update = () => { hash.value = location.hash }
// Others see the name of whoever came by a link, so it is the first thing to ask. An account already has one.
watch(guest, on => { if (on && !team.value && !myName.value) naming.value = true })
onMounted(() => { addEventListener('hashchange', update); void loadSession() })
onUnmounted(() => removeEventListener('hashchange', update))
</script>

<template>
  <main v-if="!session" class="desk"><template v-if="sessionError"><p class="notice" role="alert">{{ sessionError }}</p><button class="btn" @click="loadSession">{{ t.checkAgain }}</button></template></main>
  <Enter v-else-if="team && (!account || invite || link)" :key="`${invite} ${link}`" :invite="invite" :link="link" />
  <!-- Another account starts from nothing. -->
  <template v-else>
    <Book v-if="id" :id="id" :key="`${account?.id} ${id}`" />
    <Team v-else-if="hash === '#team' && account?.admin" :key="account.id" />
    <Home v-else :key="account?.id" />
  </template>
  <SettingsBar />
  <NameDialog />
</template>
