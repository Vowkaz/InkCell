<script setup lang="ts">
import { ref, useTemplateRef, watch } from 'vue'
import { t } from './lang.ts'
import { myName, naming } from './me.ts'

const dialog = useTemplateRef('dialog')
const name = ref('')
watch(naming, on => { if (on) { name.value = myName.value; dialog.value!.showModal() } else dialog.value!.close() }, { flush: 'post' })
function save() { myName.value = name.value.replace(/\s+/g, ' ').trim(); naming.value = false }
</script>

<template>
  <dialog ref="dialog" aria-labelledby="name-title" @close="naming = false">
    <header><h2 id="name-title" class="rule">{{ t.nameTitle }}</h2></header>
    <form class="body" @submit.prevent="save">
      <label for="my-name">{{ t.nameLabel }}</label>
      <input id="my-name" v-model="name" class="field" maxlength="40" autocomplete="nickname" autofocus>
      <p class="hint">{{ t.nameNote }}</p>
      <div class="choices"><button type="button" class="btn" @click="naming = false">{{ t.cancel }}</button><button class="btn primary">{{ t.nameSave }}</button></div>
    </form>
  </dialog>
</template>
