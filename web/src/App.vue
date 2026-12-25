<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import Book from './Book.vue'
import Home from './Home.vue'
import { guest } from './login.ts'
import { myName, naming } from './me.ts'
import NameDialog from './NameDialog.vue'
import SettingsBar from './SettingsBar.vue'

const read = () => Number(/^#book-(\d+)$/.exec(location.hash)?.[1] ?? 0)
const id = ref(read())
const update = () => { id.value = read() }
// Others see the name of whoever came by a link, so it is the first thing to ask.
watch(guest, on => { if (on && !myName.value) naming.value = true })
onMounted(() => addEventListener('hashchange', update))
onUnmounted(() => removeEventListener('hashchange', update))
</script>

<template>
  <Book v-if="id" :id="id" :key="id" />
  <Home v-else />
  <SettingsBar />
  <NameDialog />
</template>
