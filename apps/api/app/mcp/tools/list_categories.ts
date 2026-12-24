import * as z from 'zod'
import { defineTool } from '#mcp/tool'
import { categoryDirectory } from '#mcp/directory'
import { categoryGroupSummarySchema, categorySummarySchema } from '#mcp/category_projection'

const output = z.object({
  groups: z.array(
    categoryGroupSummarySchema.extend({ categories: z.array(categorySummarySchema) })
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
