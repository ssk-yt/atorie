<script setup lang="ts">
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuTrigger
} from 'reka-ui'

import { agentDefs } from '@/app/threads/mock/agents'
import AppDropdownMenuRoot from '@/components/ui/menu/AppDropdownMenuRoot.vue'
import { useMenuUI } from '@/components/ui/menu/menu'
import MenuScrollArea from '@/components/ui/menu/MenuScrollArea.vue'

import Avatar from './Avatar.vue'

/**
 * The document's agents to choose one from (fork, `picker.ts`): for a thread's window, or for
 * starting a thread beside the threads panel's +. The trigger is the slot.
 */
const { current = null, heading } = defineProps<{ current?: string | null; heading: string }>()
const emit = defineEmits<{ pick: [name: string] }>()
const cls = useMenuUI({ content: 'min-w-60', item: 'justify-start gap-2' })
</script>

<template>
  <AppDropdownMenuRoot :modal="false">
    <DropdownMenuTrigger as-child>
      <slot />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        :class="cls.content"
        align="start"
        :side-offset="4"
        data-test-id="agent-picker"
      >
        <DropdownMenuLabel class="px-2 py-1 text-2xs text-muted">{{ heading }}</DropdownMenuLabel>
        <MenuScrollArea>
          <DropdownMenuItem
            v-for="agent in agentDefs"
            :key="agent.name"
            :class="cls.item"
            :data-agent="agent.name"
            @select="emit('pick', agent.name)"
          >
            <Avatar :name="agent.name" :color="agent.color" ai size="sm" />
            <span class="font-medium">{{ agent.name }}</span>
            <span class="min-w-0 flex-1 truncate text-2xs text-muted">{{ agent.description }}</span>
            <icon-lucide-check
              v-if="agent.name === current"
              class="size-3.5 shrink-0"
              aria-hidden="true"
            />
          </DropdownMenuItem>
        </MenuScrollArea>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </AppDropdownMenuRoot>
</template>
