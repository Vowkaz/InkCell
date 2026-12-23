<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from './api.ts'

const status = ref('ready')
const check = async () => { try { status.value = (await api<{ status: string }>('GET', '/login')).status } catch { /* the page reports its own errors */ } }
onMounted(check)
</script>

<template>
  <p v-if="status !== 'ready'" class="notice" role="alert">
    <template v-if="status === 'missing'">Claude Code was not found on this computer. Install it from claude.com/claude-code and sign in.</template>
    <template v-else>Claude Code is signed out. Run <b>claude</b> in a terminal and sign in with <b>/login</b>.</template>
    <button class="btn quiet" @click="check">Check again</button>
  </p>
</template>
