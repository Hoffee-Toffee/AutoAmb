// The transport bar (STUDIO-SPEC.md section 7). Stage 2 makes it play drafts in
// short chunks with compare and variants; the controls show the shape.
import { ActionIcon, Group, SegmentedControl, Select, Text, Tooltip } from '@mantine/core'

export function TransportBar({ layer }: { layer: string | null }) {
  return (
    <Group h="100%" gap="md">
      <Tooltip label="Playback arrives in stage 2">
        <ActionIcon size="lg" radius="xl" color="blue" variant="filled" aria-label="Play" disabled>▶</ActionIcon>
      </Tooltip>
      <Text size="sm" c="dimmed">Hearing</Text>
      <Select size="xs" w={190} disabled data={[layer ? `${layer} alone` : 'the full mix', 'in the mix']} value={layer ? `${layer} alone` : 'the full mix'} aria-label="What" />
      <Text size="sm" c="dimmed">along</Text>
      <Select size="xs" w={190} disabled data={['steps with holds', 'sweep 0 → 2 → 0', 'build-up', 'hold at the probe', 'a real moment…']} value="steps with holds" aria-label="Along" />
      <SegmentedControl size="xs" disabled data={['Saved', 'Draft']} value="Draft" />
    </Group>
  )
}
