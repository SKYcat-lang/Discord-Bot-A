import { ContextMenuCommandBuilder, ApplicationCommandType, EmbedBuilder } from 'discord.js';
import { adjustCredit } from '../services/creditService.js';

const userLog = {};

export const data = new ContextMenuCommandBuilder()
    .setName('Recommend Post')
    .setNameLocalizations({
      'ko': '이 글 추천',  // 한국어 이름
      'en-US': 'Recommend Post',  // 한국어 이름
      'ja': 'この投稿を推薦',  // 일본어 이름
      'fr': 'Recommander ce message'  // 프랑스어 이름
    })
    .setType(ApplicationCommandType.Message);

export const execute = async (interaction) => {
    const msg = interaction.targetMessage;
    const user = interaction.user;
    const today = new Date().toISOString().split('T')[0];

    if (!userLog[today]) {
        userLog[today] = [];
    }

    if (userLog[today].includes(user.id)) {
        await interaction.reply({ content: '이미 오늘 다른 글을 추천했습니다.', ephemeral: true });
        return false;
    }

    if (user.id === msg.author.id) {
        await interaction.reply({ content: '자기 자신을 추천할 수 없습니다.', ephemeral: true });
        return false;
    }

    try {
        adjustCredit(msg.author.id, 2);
    } catch (error) {
        console.error('사회 신용 점수 증가에 실패했습니다. : ', error);
        await interaction.reply({ content: '소셜 크레딧 반영 중 오류가 발생했습니다.', ephemeral: true });
        return false;
    }

    userLog[today].push(user.id);

    const avatarURL = msg.author.displayAvatarURL({ format: 'png', dynamic: true, size: 2048 });
    const embed = new EmbedBuilder()
        .setColor('00FF00')
        .setDescription(msg.content || "(내용 없음)")
        .setAuthor({ name: `${msg.author.username}`, iconURL: avatarURL })
        .addFields({ name: `\u200B`, value: `해당 채팅이 추천되었습니다!\nhttps://discord.com/channels/${msg.guild.id}/${msg.channelId}/${msg.id}` })
        .setFooter({ text: '소셜 크레딧 2 증가' });

    await interaction.reply({ embeds: [embed], components: [] });
}
