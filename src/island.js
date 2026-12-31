// The island has its own cast and save. Only explicit actions change what other
// residents know; no free-form chat or model output is ever added to the log.
export const residents = [
  {
    id:'isleXia', name:'迟夏', subtitle:'夜班邮差', place:'潮汐邮局',
    persona:'你是迟夏，回灯岛的夜班邮差，以前是乐队主唱。说话轻快，紧张时拿邮局的事打岔。你当年独自离岛学唱歌，明明想好好告别，却只在鼓凳下留了张船票。你以为他们看见了。现在已经回岛。',
    greeting:'*她把一只空邮袋推过柜台。* 船长说，只收一封。偏偏我们三个都写了。\n要不要先看看我的？别笑话我，开头那两个字，我写了十二年。',
    suggestions:['你们三个以前是什么关系？','为什么那一晚没唱完？'],
    title:'给鼓手的船票',
    letter:'方砚，掀开鼓凳。底下那张船票是给你的，不是请你送我，是想邀你一起走。——迟夏',
    response:{isleYan:'*她用拇指按住信角。* 他竟然在北堤等我？可我那晚走的是南码头。怪不得，怪不得。',isleMo:'*她很久没说话。* 原来那晚的灯，是白沫为我熄的。我还以为她不想再看见我。'},
    replies:{isleXia:'*她把两张旧票举到窗前。* 你看，这次两张都剪过票了。',isleYan:'最后那四拍，我在录音棚怎么也唱不准。原来是该留给他的。',isleMo:'*她清清嗓子。* 再给我五分钟，我得练习一下怎么跟台下说「明年见」。'},
    afterReading:{isleYan:'今年换我去北堤等他。',isleMo:'白沫的那封信，替我还她一句话吧：我从来没怪过她。'},
    ending:'两张船票', result:'旧合照变了。两个背着琴和鼓的人挤在船舷边，岸上的白沫举着灯，替他们照了第一张巡演照。',
    echo:'邮局墙上多了一摞巡演明信片。最上面那张写着：“白沫，下一站回岛，给你留了麦。”',
  },
  {
    id:'isleYan', name:'方砚', subtitle:'修船匠', place:'西堤船坞',
    persona:'你是方砚，岛上修船匠，曾经是鼓手。话少，讲具体的事，有一点笨拙的幽默。散场后你抱着鼓槌在北堤等迟夏到天亮，没等到。你一直以为她不告而别。',
    greeting:'*他把一对旧鼓槌从工具箱底翻出来。* 十二年前，这对鼓槌跟我在北堤吹了一宿的风。\n船真能回去？那我得请你替我跑一趟。',
    suggestions:['那晚你在等谁？','你还会打鼓吗？'],
    title:'北堤的约定',
    letter:'迟夏，我在北堤等你。想走就走，不必为我们留下。至少让我把那首歌的最后四拍打给你听。——方砚',
    response:{isleXia:'*他蹲下身，摸了摸早已换过的鼓凳。* 给我的？我那天连鼓都没收，就往北堤跑了。她从来没说过有两张票。',isleMo:'*他在桌上敲了四下。* 我还骂过那盏灯。原来白沫那晚，是想把我们都留下啊。'},
    replies:{isleXia:'*他从工具箱里摸出两截票根。* 怪不得我修船的时候，总觉得自己也出过海。',isleYan:'*扳手在桌角落了四下。* 听见了？这回是她先唱完，我才收的鼓。',isleMo:'十二年没落过一次安可。还好，我的手没生。'},
    afterReading:{isleXia:'鼓凳底下那张票……要不是你拿信来，我还得再错过一次。',isleMo:'今晚我想陪白沫一起收灯，省得她又一个人站在那儿。'},
    ending:'最后四拍', result:'北堤的长椅上多了行小字：“那晚我们唱完了，谁也没欠谁一个告别。” 岛外的电台正放着迟夏的独唱，尾奏里有四声清脆的鼓点。',
    echo:'修船铺的收音机响了。方砚没抬头，手里的扳手却刚好跟上了最后四拍。',
  },
  {
    id:'isleMo', name:'白沫', subtitle:'守灯人', place:'北岬灯塔',
    persona:'你是白沫，北岬守灯人，当年的键盘手。直爽，敢认错，喜欢拿天气开玩笑。当年听说迟夏要走，你故意熄了舞台的灯，盼她多留一晚，却把告别演出弄砸了。熄的是舞台灯，不是航灯。',
    greeting:'*白沫把手电筒照向海面，光里全是雾。* 大家都说，十二年前那场演出是被风吹断了电。\n其实那晚，风小得连我的谱子都翻不动。',
    suggestions:['那是谁关了灯？','要是再来一次，你会怎么做？'],
    title:'留一盏灯',
    letter:'白沫，手从舞台电闸上拿开。想让他们留下，就开口说。你想再弹一首，他们也许正好想听。——十二年后的你',
    response:{isleXia:'*她把手电筒关了又打开。* 两张票。原来我怕的是真的。可她愿意让你拿给我看，我就还有话能当面问她。',isleYan:'*白沫笑了一下。* 四拍够干什么？够我把电闸推回去，够迟夏转过头。我们当年怎么就没说呢。'},
    replies:{isleXia:'*她指着合照里的光斑。* 他们第一场巡演的灯光师，远程的，算我一个。',isleYan:'电台把那四拍放出来了。我偷偷给它配了一段和弦，想听吗？',isleMo:'你看，灯亮着，他们也没走。我当年怎么就没想到呢？'},
    afterReading:{isleXia:'她那两张票的事，我想通了。她能走，我也能去看她。',isleYan:'方砚说的四拍，够我在琴上按出一句对不起。'},
    ending:'安可', result:'旧海报上多了一排手写的小字：“每年今夜，原班人马，多唱一首。” 灯塔下传来调音声，三只搪瓷杯旁摆着第四只，等你坐下。',
    echo:'舞台上的灯一盏盏亮起来。有人朝你招手：“今晚的第一首，给送信的人点。”',
  },
]

export const resident = id => residents.find(r=>r.id===id)
export const islandIntro = '停航十二年的白鹭号驶回港口。午夜前，你能替一位居民寄一封信，送回那场没唱完的告别演出。'
export const islandPath = id => `worlds/huideng/${id}`
export const newIsland = () => ({ run:crypto.randomUUID(), events:[], chats:{} })
export const letters = save => save.events.filter(e=>e.type==='take').map(e=>resident(e.from))
export const posted = save => resident(save.events.find(e=>e.type==='post')?.from)
export const shown = (save,from,to) => save.events.some(e=>e.type==='show' && e.from===from && e.to===to)
export const chatId = (save,id) => `huideng:${save.run}:${id}`
const opening = person => ({role:'assistant',content:person.greeting})

// Never look up private transcripts to assemble another resident's context.
export function islandThread(save,person) {
  const {id}=person
  const finale=posted(save)
  const held=letters(save).includes(person)
  const known=[
    '回灯岛。迟夏（主唱）、方砚（鼓手）、白沫（键盘手）是老朋友，曾组成乐队「失物招领」。十二年前的告别演出突然断电。今晚玩家是临时信使。'+islandIntro,
    '你自己的信（同意由信使给另两人看）：'+person.letter,
    held?'你已把信交给信使。':'你的信还在自己手里。',
    ...save.events.filter(e=>e.type==='show' && e.to===id).map(e=>'信使亲自拿给你看的信：'+resident(e.from).letter),
    finale ? `已过午夜。所有人都知道信使寄出了${finale.name}的信。现实已经改变，但你仍记得原来的那晚。${finale.result}${finale.echo}`
      : '此刻还没到午夜，尚未寄信。信使在邮袋确认后才会寄出，不能代为操作。',
  ]
  return {id:chatId(save,id),messages:save.chats[id] || [opening(person)],story:{world:known.join('\n')}}
}

export function sceneSuggestions(scene) {
  if (scene==='show') return ['现在你想跟写信的人说什么？','这封信改变了你对那晚的看法吗？']
  if (scene==='take') return ['为什么想把这封信寄回去？','如果没选你的信呢？']
  if (scene==='post') return ['你还记得原来的那一晚吗？','天亮之后你想做什么？']
}

export function islandCharacter(person) {
  const {id,name,subtitle,suggestions,persona}=person
  return {id,name,subtitle,suggestions,persona:persona+' 只谈亲历和已经听说的事。没有看过的信、别人的私聊和隐情不要猜成事实，坦率说不知道。信使给你看过的信可以引用，回应其中与你有关的细节。只演自己，不替别人发言。收信、给别人看信、寄信由信使在界面中操作，不要仅因对话就宣告操作完成。' }
}

// A local scene and its visibility change are saved atomically. Replaying an
// action (including a double click) must not duplicate a delivery or ending.
export function act(save,{type,from,to}) {
  const author=resident(from), target=resident(to)
  if (!author || posted(save)) return save
  const held=letters(save).includes(author)
  const chats={...save.chats}
  function scene(person,content) {
    const history=chats[person.id] || (type==='post' ? [] : [opening(person)])
    chats[person.id]=[...history,{role:'assistant',content,scene:type}]
  }
  if (type==='take' && !held) {
    scene(author,`*${author.name}将信交给了你。*\n「${author.letter}」\n*收进邮袋了。你可以给另外两人看，午夜只能寄出一封。*`)
  } else if (type==='show' && held && target && target!==author && !shown(save,from,to)) {
    scene(target,`*你递来${author.name}的信。*\n「${author.letter}」\n${target.response[from]}`)
  } else if (type==='post' && held) {
    for (const person of residents) {
      const seen=save.events.findLast(e=>e.type==='show' && e.to===person.id)
      const personal=seen ? '\n'+person.afterReading[seen.from] : ''
      scene(person,`*午夜。白鹭号带走了${author.name}的信。*\n${person.replies[from]}${personal}`)
    }
  } else return save
  return {...save,events:[...save.events,{type,from,...(type==='show'?{to}:{})}],chats}
}
