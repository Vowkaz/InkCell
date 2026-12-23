<script setup lang="ts">
import { lang, t } from './lang.ts'
import { names } from './texts.ts'
</script>

<template><label class="lang"><select v-model="lang" :aria-label="`${t.language} / Language`"><option v-for="(name, code) in names" :key="code" :value="code" :lang="code">{{ name }}</option></select></label></template>
