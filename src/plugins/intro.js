const INTRODUCTION = "Hi! Myself Nexus. I am a Whatsapp Bot created by Mubashir. I can help Mubashir see Once view messages, Edited messages, Deleted messages. He can also use Calculator and AI inside the chat. Isn't that crazy?";

export default {
  name: 'intro',
  category: 'tools',
  description: 'Send the Nexus introduction in this chat',
  usage: '.intro',
  ownerOnly: true,

  async execute(ctx) {
    await ctx.reply(INTRODUCTION);
  },
};

export { INTRODUCTION };
