import { z } from 'zod';
import { getTodoState, removeTodo } from '../store';
import { tool, toolError } from '../../../../core/capabilities/domain-tools';

export const removeTodoTool = tool(
  'write',
  'Delete a local personal to-do. An unknown id returns NOT_FOUND.',
  z.object({ id: z.string().min(1).max(512) }).strict(),
  ({ id }) => {
    const target = getTodoState().items.find((item) => item.id === id);
    if (!target) throw toolError('NOT_FOUND', 'The to-do does not exist or was already deleted.');
    return { removedId: id, ...removeTodo(id) };
  },
);
