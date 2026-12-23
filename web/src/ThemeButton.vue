<script setup lang="ts">
import { t } from './lang.ts'
import { nextTheme, theme } from './theme.ts'
</script>

<template><button type="button" :title="t.themeHint" @click="nextTheme">{{ t.theme[theme] }}</button></template>
