# 테스트용 만화 파일 만들기: python3 -I test/make-fixtures.py <출력 폴더>
import sys, os, io, zipfile
from PIL import Image, ImageDraw
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
def img(i, fmt='JPEG', w=600, h=900):
    im = Image.new('RGB', (w, h), ((i*40) % 256, (i*90) % 256, 200))
    d = ImageDraw.Draw(im); d.rectangle([20, 20, w-20, h-20], outline='white', width=8)
    d.text((w//2-20, h//2), f'P{i}', fill='white')
    b = io.BytesIO(); im.save(b, fmt); return b.getvalue()
# 순서가 뒤섞인 ZIP: 자연 정렬(2 < 10), 저장/압축 섞기, 하위 폴더, 맥 찌꺼기, 한글 CP949 이름
with zipfile.ZipFile(os.path.join(out, 'mixed.cbz'), 'w') as z:
    for i in [10, 2, 1, 3, 11]:
        z.writestr(zipfile.ZipInfo(f'vol/{i}.jpg'), img(i), compress_type=zipfile.ZIP_STORED if i % 2 else zipfile.ZIP_DEFLATED)
    z.writestr('__MACOSX/vol/._1.jpg', b'junk')
    z.writestr('vol/readme.txt', b'hello')
    z.writestr('vol/12.png', img(12, 'PNG'), compress_type=zipfile.ZIP_DEFLATED)
# CP949 이름 (UTF-8 플래그 없음)
class CP(zipfile.ZipInfo):
    def _encodeFilenameFlags(self): return self.filename.encode('cp949'), self.flag_bits
with zipfile.ZipFile(os.path.join(out, 'korean.zip'), 'w') as z:
    z.writestr(CP('표지.jpg'), img(1)); z.writestr(CP('002.jpg'), img(2)); z.writestr(CP('003.webp'), img(3, 'WEBP'))
# 쪽 많은 큰 책 (미리 읽기 시험)
with zipfile.ZipFile(os.path.join(out, 'big.cbz'), 'w') as z:
    for i in range(1, 121): z.writestr(f'{i:03d}.jpg', img(i, w=1200, h=1800))
# 그림 폴더
os.makedirs(os.path.join(out, 'folder-book'), exist_ok=True)
for i in [1, 2, 10]: open(os.path.join(out, 'folder-book', f'{i}.png'), 'wb').write(img(i, 'PNG'))
# PDF
pages = [Image.open(io.BytesIO(img(i))) for i in range(1, 6)]
pages[0].save(os.path.join(out, 'book.pdf'), save_all=True, append_images=pages[1:])
# 7z용 원본
os.makedirs(os.path.join(out, 'src7z', 'ch1'), exist_ok=True)
for i in [1, 2, 10]: open(os.path.join(out, 'src7z', 'ch1', f'{i}.jpg'), 'wb').write(img(i))
open(os.path.join(out, 'src7z', 'ch1', 'empty.txt'), 'wb').write(b'')
print('ok')
