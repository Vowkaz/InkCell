<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from './api.ts'
import { t } from './lang.ts'

const status = ref('ready')
const check = async () => { try { status.value = (await api<{ status: string }>('GET', '/login')).status } catch { /* the page reports its own errors */ } }
onMounted(check)
</script>

<template>
  <p v-if="status !== 'ready'" class="notice" role="alert">
    {{ status === 'missing' ? t.loginMissing : t.loginOut }}
    <button class="btn quiet" @click="check">{{ t.checkAgain }}</button>
  </p>
</template>
