import {describe,it,expect} from 'vitest';
import {imagePath,contentParts} from '../src/ui/image-content';
describe('题目本地图片引用',()=>{
    it('保留旧题干和填空标记',()=>expect(contentParts('原题 {{1}}\n下一行')).toEqual([{kind:'text',text:'原题 {{1}}\n下一行'}]));
    it('支持Wiki引用、显示宽度和Markdown空格路径',()=>{
        expect(contentParts('前![[91@附件/图.png|400]]后![网络图](<91@附件/a b.jpg>)')).toEqual([{kind:'text',text:'前'},{kind:'image',path:'91@附件/图.png',alt:'图.png',width:400},{kind:'text',text:'后'},{kind:'image',path:'91@附件/a b.jpg',alt:'网络图',width:undefined}]);
    });
    it.each(['https://example.com/a.png','file:///C:/a.png','data:image/png,x','../a.png','a/%2e%2e/b.png','C:/a.png','/a.png','a\\b.png','a.svg','a.png#x','a/%00.png'])('拒绝非知识库位图路径 %s',p=>expect(imagePath(p)).toBeNull());
    it('非法引用保留为文字，不执行HTML',()=>expect(contentParts('<script>x</script>![x](https://example.com/a.png)')).toEqual([{kind:'text',text:'<script>x</script>'},{kind:'text',text:'![x](https://example.com/a.png)'}]));
    it('解码路径但不解码为外部URL',()=>{expect(imagePath('91@附件/a%20b.png')).toBe('91@附件/a b.png');expect(imagePath('https%3A//a.png')).toBeNull();});
});
