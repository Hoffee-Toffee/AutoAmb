// The Listen place (STUDIO-SPEC.md section 6): marks inbox and packs on the
// left, a timeline of a window with each sound drawn. Stage 4.
import { Paper, Text, Title } from '@mantine/core'

export function ListenPlace() {
  return (
    <Paper withBorder p="lg">
      <Title order={4}>Listen</Title>
      <Text size="sm" c="dimmed" mt="xs">
        Stage 4: marks inbox and packs, a window around a mark, time, cut, join or a layer's next activation, lanes with every sound and
        its fades, As heard / Saved / Draft. Until then, the classic Studio's timeline is at <a href="/classic/">/classic</a>.
      </Text>
    </Paper>
  )
}
