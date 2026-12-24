import * as z from 'zod'
import { defineTool } from '#mcp/tool'
import { categoryDirectory } from '#mcp/directory'
import { flow } from '#mcp/schemas'

const output = z.object({
  groups: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      kind: flow.describe('Whether its categories count as income or expense'),
      isHidden: z.boolean(),
      categories: z.array(z.object({ id: z.number(), name: z.string(), isHidden: z.boolean() })),
    })
  ),
})

export const listCategories = defineTool({
  name: 'list_categories',
  access: 'read',
  title: 'Categories',
  description:
    "The household's category groups with their categories (ids and names in the reader's language). Use the ids with get_category_detail and search_transactions.",
  input: z.object({}),
  output,
  async run(_args, ctx) {
    const { tree } = await categoryDirectory(ctx)
    return {
      groups: tree.map(({ group, categories }) => ({
        id: group.id,
        name: group.name,
        kind: group.kind,
        isHidden: group.isHidden,
        categories: categories.map((category) => ({
          id: category.id,
          name: category.name,
          isHidden: category.isHidden,
        })),
      })),
    }
  },
})
