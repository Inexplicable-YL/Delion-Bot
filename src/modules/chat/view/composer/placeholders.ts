const chatPlaceholders = [
  'chat.how_can_i_help',
  'chat.placeholder_tell_me',
  'chat.placeholder_start_with',
  'chat.placeholder_describe_task',
  'chat.placeholder_paste_something',
  'chat.placeholder_what_next',
  'chat.placeholder_plan_build_debug',
] as const;

export function pickChatPlaceholder(random = Math.random): string {
  return chatPlaceholders[
    Math.min(chatPlaceholders.length - 1, Math.floor(random() * chatPlaceholders.length))
  ]!;
}
