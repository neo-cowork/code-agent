// 教学实验室（GPT-1 / nanoGPT）的演示语料与样本数据。
// 中英文各有独立样本集，服务同一教学概念；中文集逐字保持原样，英文集全英文且与英文说明文案的编号一致。

export interface LabSampleSet {
  gpt1: {
    sampleDialogues: Array<{ user: string; assistant: string }>;
    tokenizer: {
      defaultInput: string;
      vocab: Record<string, number>;
    };
    inference: {
      responses: Record<string, string[]>;
      suggestions: string[];
      defaults: string[];
      tokens: string[];
    };
  };
  nanogpt: {
    dataPreparation: {
      shakespearePreview: string;
      tokenizedPreview: Array<{ char: string; id: number }>;
      encodingAnalogy: string;
    };
    tokenizer: {
      sampleText: string;
      charTokens: Array<{ text: string; id: number }>;
      bpeTokens: Array<{ text: string; id: number }>;
    };
    finetuning: {
      scratch: string;
      gpt2: string;
    };
    inference: {
      defaultPrompt: string;
      tokenDistribution: Array<{ token: string; prob: number }>;
      highTempOutputs: string[];
      lowTempOutput: string;
      balancedOutputs: string[];
    };
  };
}

const labSamplesInnerZh: LabSampleSet = {
  gpt1: {
    sampleDialogues: [
      { user: '你好', assistant: '你好！很高兴和你聊天。' },
      { user: '今天天气怎么样', assistant: '我无法看到外面的天气，你那里天气如何？' },
      { user: '你叫什么名字', assistant: '我是一个AI助手，你可以叫我小助手。' },
      { user: '给我讲个笑话', assistant: '好的！为什么程序员不喜欢户外？因为有太多的bugs！' },
      { user: '你会做什么', assistant: '我可以回答问题、聊天、讲笑话，还能帮你思考问题。' },
      { user: '你喜欢什么颜色', assistant: '作为AI，我没有真正的偏好，但我觉得蓝色很平静。' },
      { user: '帮我写一首诗', assistant: '春风拂面暖，花开满园香。愿你心情好，快乐每一天。' },
      { user: '今天心情不好', assistant: '我理解你的感受。要不要聊聊发生了什么？我在这里陪你。' },
    ],
    tokenizer: {
      defaultInput: '你好，今天天气怎么样？',
      vocab: {
        '你': 42, '好': 18, '，': 5, '今': 67, '天': 89, '天气': 123,
        '怎么': 156, '样': 78, '我': 12, '是': 34, '一': 56, '个': 90,
        '助': 112, '手': 145, '很': 23, '高': 45, '兴': 78, '和': 91,
        '聊': 134, '聊天': 167, '。': 3, '！': 4, '？': 6, '的': 8,
        '不': 15, '能': 28, '看': 39, '到': 51, '外': 63, '面': 75,
        '那': 87, '里': 99, '如': 111, '何': 122, '用户': 200, '助手': 201,
        ':': 2, '\n': 1, ' ': 0,
      },
    },
    inference: {
      responses: {
        '你好': ['你好！很高兴和你聊天。', '你好！有什么我可以帮你的吗？', '你好啊！今天过得怎么样？'],
        '今天天气怎么样': ['我无法看到外面的天气，你那里天气如何？', '作为AI，我没办法观察天气，不过希望你那边阳光明媚！'],
        '你叫什么名字': ['我是一个AI助手，你可以叫我小助手。', '我是你的AI对话伙伴，很高兴认识你！'],
        '给我讲个笑话': ['好的！为什么程序员不喜欢户外？因为有太多的bugs！', '程序员最喜欢的饮料是什么？Java咖啡！'],
        '你会做什么': ['我可以回答问题、聊天、讲笑话，还能帮你思考问题。', '我能和你聊天，回答问题，给你一些建议。'],
        '再见': ['再见！希望我们的对话让你开心。', '拜拜！期待下次聊天！'],
      },
      suggestions: ['你好', '给我讲个笑话', '你会做什么'],
      defaults: [
        '这是个有趣的问题，让我想想…',
        '我理解你的意思，不过作为一个小模型，我的知识有限。',
        '嗯，这个话题很有意思！你能告诉我更多吗？',
      ],
      tokens: ['你', '好', '我', '是', '的', '很', '高', '兴', '和', '聊', '天', '！', '？', '。'],
    },
  },
  nanogpt: {
    dataPreparation: {
      shakespearePreview: `第一市民：
在我们继续之前，请听我说。

众人：
说吧，说吧。

第一市民：
你们都宁愿死也不愿挨饿吗？

众人：
是的，是的。

第一市民：
首先，你们知道凯厄斯·马修斯是人民的死敌。`,
      tokenizedPreview: [
        { char: '第', id: 24 },
        { char: '一', id: 47 },
        { char: '市', id: 56 },
        { char: '民', id: 57 },
        { char: '：', id: 10 },
        { char: '\n', id: 0 },
      ],
      encodingAnalogy: '💡 就像给班级同学编学号一样！「第」是24号，「一」是47号…',
    },
    tokenizer: {
      sampleText: '今天天气真好！',
      charTokens: [
        { text: '今', id: 12 },
        { text: '天', id: 35 },
        { text: '天', id: 35 },
        { text: '气', id: 48 },
        { text: '真', id: 56 },
        { text: '好', id: 23 },
        { text: '！', id: 5 },
      ],
      bpeTokens: [
        { text: '今天', id: 1520 },
        { text: '天气', id: 2890 },
        { text: '真好', id: 4521 },
        { text: '！', id: 5 },
      ],
    },
    finetuning: {
      scratch: `罗密欧：我不是我的主人，不是法国国王，
因此我也不是我灵魂的人。
我没有更多的话要说，但我是个傻瓜。
（语法有点乱，意思不太通顺）`,
      gpt2: `罗密欧：且慢！那边窗户透出什么光芒？
那是东方，而朱丽叶就是太阳。
升起吧，美丽的太阳，驱散那嫉妒的月亮。
（经典名句，优美流畅！）`,
    },
    inference: {
      defaultPrompt: '她是一个',
      tokenDistribution: [
        { token: '美丽', prob: 0.15 },
        { token: '温柔', prob: 0.12 },
        { token: '可爱', prob: 0.10 },
        { token: '善良', prob: 0.08 },
        { token: '聪明', prob: 0.07 },
        { token: '勇敢', prob: 0.06 },
        { token: '神秘', prob: 0.05 },
        { token: '奇怪', prob: 0.04 },
        { token: '疯狂', prob: 0.03 },
        { token: '混乱', prob: 0.03 },
      ],
      highTempOutputs: [
        `{prompt} 在星光闪烁的梦境深处，
月亮与蝴蝶跳着奇异的舞蹈，
时间化作流水，流向未知的彼岸……
（创意爆棚但有点跳跃！）`,
        `{prompt} 当彩虹学会了唱歌，
云朵变成了棉花糖的海洋，
所有的故事都开始倒着讲……
（天马行空，充满想象！）`,
      ],
      lowTempOutput: `{prompt} 她是这个世界上最美丽的人。
每天早上，太阳升起，她就会醒来。
她喜欢在花园里散步，看着花儿开放。
（稳定可靠，但比较平淡）`,
      balancedOutputs: [
        `{prompt} 她站在窗边，望着远方的山峦。
晚风轻轻吹过她的发丝，
带来了春天的气息和未知的期待。
（既有意境又通顺！）`,
        `{prompt} 月光洒落在古老的石板路上，
她轻轻哼着那首熟悉的歌谣，
仿佛时光倒流，回到了那个夏天。
（优美流畅，情感丰富！）`,
      ],
    },
  },
};

const labSamplesInnerEn: LabSampleSet = {
  gpt1: {
    sampleDialogues: [
      { user: 'Hello', assistant: 'Hello! Nice to chat with you.' },
      { user: 'How is the weather today?', assistant: "I can't see the weather outside. How is it where you are?" },
      { user: 'What is your name?', assistant: 'I am an AI assistant. You can call me Helper.' },
      { user: 'Tell me a joke', assistant: 'Sure! Why do programmers dislike nature? Too many bugs!' },
      { user: 'What can you do?', assistant: 'I can answer questions, chat, tell jokes, and help you think through ideas.' },
      { user: 'What is your favorite color?', assistant: "As an AI, I don't have real preferences, though blue feels calm." },
      { user: 'Write a short poem for me', assistant: 'Warm spring breeze across the yard, flowers bloom in morning light. May your day feel soft and bright.' },
      { user: 'I feel down today', assistant: "I hear you. Would you like to talk about what happened? I'm here with you." },
    ],
    tokenizer: {
      defaultInput: 'Hello, how is the weather today?',
      vocab: {
        Hello: 42, hello: 43, Hi: 18, ',': 5, today: 67, day: 89, weather: 123,
        how: 156, what: 78, I: 12, is: 34, a: 56, an: 90,
        helpful: 112, joke: 145, nice: 23, to: 45, meet: 79, you: 91,
        chat: 134, talking: 167, '.': 3, '!': 4, '?': 6, the: 8,
        not: 15, can: 28, see: 39, outside: 63, world: 75,
        there: 87, happy: 99, ing: 111, do: 122, User: 200, Assistant: 201,
        ':': 2, '\n': 1, ' ': 0,
      },
    },
    inference: {
      responses: {
        hello: ['Hello! Nice to chat with you.', 'Hello! How can I help you today?', 'Hi there! How is your day going?'],
        'how is the weather': ["I can't see the weather outside. How is it where you are?", "As an AI, I can't check the weather, but I hope it's sunny where you are!"],
        'what is your name': ['I am an AI assistant. You can call me Helper.', "I'm your AI chat companion — nice to meet you!"],
        'tell me a joke': ['Sure! Why do programmers dislike nature? Too many bugs!', "What's a programmer's favorite drink? Java!"],
        'what can you do': ['I can answer questions, chat, tell jokes, and help you think through ideas.', 'I can chat with you, answer questions, and offer suggestions.'],
        bye: ['Goodbye! Hope you enjoyed our chat.', 'Bye! Looking forward to chatting again!'],
      },
      suggestions: ['Hello', 'Tell me a joke', 'What can you do?'],
      defaults: [
        "That's an interesting question — let me think…",
        'I see what you mean, though as a small model my knowledge is limited.',
        "That's a fun topic! Can you tell me more?",
      ],
      tokens: ['Hello', 'Hi', 'I', 'am', 'very', 'happy', 'to', 'chat', 'with', 'you', 'today', '!', '?', '.'],
    },
  },
  nanogpt: {
    dataPreparation: {
      shakespearePreview: `First Citizen:
Before we proceed any further, hear me speak.

All:
Speak, speak.

First Citizen:
You are all resolved rather to die than to famish?

All:
Resolved. resolved.

First Citizen:
First, you know Caius Marcius is chief enemy to the people.`,
      tokenizedPreview: [
        { char: 'F', id: 18 },
        { char: 'i', id: 47 },
        { char: 'r', id: 56 },
        { char: 's', id: 57 },
        { char: 't', id: 58 },
        { char: ':', id: 10 },
        { char: '\n', id: 0 },
      ],
      encodingAnalogy: '💡 Just like assigning student ID numbers! "F" is #18, "i" is #47…',
    },
    tokenizer: {
      sampleText: 'Learning!',
      charTokens: [
        { text: 'L', id: 24 },
        { text: 'e', id: 43 },
        { text: 'a', id: 39 },
        { text: 'r', id: 56 },
        { text: 'n', id: 52 },
        { text: 'i', id: 47 },
        { text: 'n', id: 52 },
        { text: 'g', id: 45 },
        { text: '!', id: 2 },
      ],
      bpeTokens: [
        { text: 'Learn', id: 1842 },
        { text: 'ing', id: 278 },
        { text: '!', id: 0 },
      ],
    },
    finetuning: {
      scratch: `ROMEO:
I am not my lord, nor king of France,
Therefore I am not the man of my soul.
I have no more to say, yet I am a fool.
(Grammar is tangled and the meaning drifts)`,
      gpt2: `ROMEO:
But, soft! what light through yonder window breaks?
It is the east, and Juliet is the sun.
Arise, fair sun, and kill the envious moon.
(Classic verse, fluent and vivid!)`,
    },
    inference: {
      defaultPrompt: 'She was a',
      tokenDistribution: [
        { token: 'bright', prob: 0.15 },
        { token: 'gentle', prob: 0.12 },
        { token: 'kind', prob: 0.10 },
        { token: 'clever', prob: 0.08 },
        { token: 'brave', prob: 0.07 },
        { token: 'quiet', prob: 0.06 },
        { token: 'curious', prob: 0.05 },
        { token: 'strange', prob: 0.04 },
        { token: 'wild', prob: 0.03 },
        { token: 'chaotic', prob: 0.03 },
      ],
      highTempOutputs: [
        `{prompt} compass made of starlight in the middle of a dream,
where moths and moons danced across painted clocks
and time poured like water toward an unknown shore…
(Bursts of creativity, though a bit jumpy!)`,
        `{prompt} song that rainbows learned to hum,
turning clouds into oceans of spun sugar
where every story began telling itself backward…
(Wildly imaginative and unpredictable!)`,
      ],
      lowTempOutput: `{prompt} bright and steady traveler.
Every morning, when the sun rose, she walked through the garden.
She liked watching the flowers open in the quiet air.
(Reliable and clear, though a bit plain)`,
      balancedOutputs: [
        `{prompt} quiet dreamer standing by the window, looking toward the hills.
The evening breeze brushed past her hair,
carrying the scent of spring and an unspoken promise.
(Vivid and fluent!)`,
        `{prompt} traveler walking down a moonlit cobblestone lane.
She hummed a familiar tune under her breath,
as if time itself had turned back to that warm summer.
(Graceful and expressive!)`,
      ],
    },
  },
};

export const labSamplesZh = { labSamples: labSamplesInnerZh };
export const labSamplesEn = { labSamples: labSamplesInnerEn };
