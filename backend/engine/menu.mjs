export const menu=[
  ['latte','茉莉轻乳茶',18],['coffee','生椰拿铁',16],['oolong','桂花乌龙',15],['berry','青梅气泡水',12],
  ['toast','厚蛋吐司',15,'food'],['wrap','蔬菜卷饼',18,'food'],['rice','香菇鸡肉饭',26,'food']
].map(([id,name,price,category='tea'])=>({id,name,price,category}))
