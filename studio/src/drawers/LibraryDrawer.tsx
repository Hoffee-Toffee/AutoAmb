// The Library drawer (STUDIO-SPEC.md section 10). Stage 3 adds listen-through,
// waveforms, file-problem flags and copies; this lists the folders.
import { Drawer, List, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'

export function LibraryDrawer({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const folders = useQuery({ queryKey: ['folders'], queryFn: () => api<string[]>('/api/folders'), enabled: opened })
  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="lg" title="Library">
      <Text size="sm" c="dimmed" mb="sm">Folders in the library. Listen-through, waveforms and flags arrive in stage 3.</Text>
      <List size="sm">{(folders.data ?? []).map((f) => <List.Item key={f}>{f}</List.Item>)}</List>
    </Drawer>
  )
}
