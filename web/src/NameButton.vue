<script setup lang="ts">
import { t } from './lang.ts'
import { myName, naming } from './me.ts'
</script>

<template><button type="button" @click="naming = true">{{ t.myName(myName) }}</button></template>
