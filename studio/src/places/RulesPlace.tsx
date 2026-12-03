// The Rules place (STUDIO-SPEC.md section 12): director, tags, project defaults. Stage 5.
import { Paper, Table, Text, Title } from '@mantine/core'
import { useDraft } from '../state/draft'
import type { TagRule } from '../model/rules'

export function RulesPlace() {
  const tags = (useDraft((s) => s.draft['tags.json']) ?? {}) as Record<string, TagRule>
  return (
    <Paper withBorder p="lg">
      <Title order={4}>Rules</Title>
      <Text size="sm" c="dimmed" mt="xs" mb="md">Stage 5 adds the director form with the global curve, editable tags and project defaults. Read-only for now:</Text>
      <Table striped withTableBorder>
        <Table.Thead>
          <Table.Tr><Table.Th>Tag</Table.Th><Table.Th>At most</Table.Th><Table.Th>Never with</Table.Th><Table.Th>Notes</Table.Th></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {Object.entries(tags).map(([tag, r]) => (
            <Table.Tr key={tag}>
              <Table.Td>{tag}</Table.Td>
              <Table.Td>{r.limit ?? '–'}</Table.Td>
              <Table.Td>{r.excludes?.join(', ') ?? ''}</Table.Td>
              <Table.Td>{r.notes ?? ''}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  )
}
