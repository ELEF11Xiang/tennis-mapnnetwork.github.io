import csv
from pathlib import Path
from xml.sax.saxutils import escape
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "签表图"
OUT.mkdir(exist_ok=True)
ROUNDS = ["R128","R64","R32","R16","QF","SF","F"]
LABELS = ["128强","64强","32强","16强","八强","四强","决赛"]
W,H = 4300, 2600
NW, GAP, STEP, TOP = 244, 28, 272, 190
BG, INK, MUTED, LINE, GOLD = "#102a42","#f3f7fb","#9eb6c9","#47718a","#ffc66b"
fonts = {}
def font(size):
    if size not in fonts:
        for p in ["C:/Windows/Fonts/msyh.ttc","C:/Windows/Fonts/arial.ttf"]:
            try:
                fonts[size] = ImageFont.truetype(p,size)
                break
            except OSError:
                pass
        else:
            fonts[size] = ImageFont.load_default()
    return fonts[size]

def generate(tour, title):
    with (ROOT / f"data/raw/{tour}_matches_2026.csv").open(encoding="utf-8-sig",newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["tourney_name"] == "Roland Garros" and r["round"] in ROUNDS]
    by = {(r["round"],r["winner_name"]):r for r in rows}
    final, = [r for r in rows if r["round"] == "F"]
    seen = set()
    def tree(r, level):
        key = (r["round"],r["winner_name"])
        assert key not in seen, key
        seen.add(key)
        if level == 0:
            children = [{"name":r["winner_name"],"seed":r["winner_seed"]},
                        {"name":r["loser_name"],"seed":r["loser_seed"]}]
        else:
            children = [tree(by[(ROUNDS[level-1],r[k])],level-1) for k in ["winner_name","loser_name"]]
        return {"name":r["winner_name"],"score":r["score"],"level":level,"children":children}
    root = tree(final,6)
    assert len(seen)==len(rows)==127
    im=Image.new("RGB",(W,H),BG)
    d=ImageDraw.Draw(im)
    svg=[f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',f'<rect width="100%" height="100%" fill="{BG}"/>']
    def rect(x,y,w,h,c,rx=0):
        d.rounded_rectangle((x,y,x+w,y+h),radius=rx,fill=c)
        svg.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{c}"/>')
    def txt(x,y,s,size,c=INK):
        d.text((x,y),s,font=font(size),fill=c,anchor="lm")
        svg.append(f'<text x="{x}" y="{y}" font-family="Microsoft YaHei,Arial,sans-serif" font-size="{size}" fill="{c}" dominant-baseline="central">{escape(s)}</text>')
    def line(points):
        d.line(points,fill=LINE,width=2)
        svg.append('<polyline points="'+' '.join(f'{x},{y}' for x,y in points)+f'" fill="none" stroke="{LINE}" stroke-width="2"/>')
    txt(32,48,f"2026 法国网球公开赛  /  {title}签表",38)
    txt(32,100,"Roland Garros  ·  128签  ·  实际比赛结果",22,MUTED)
    center=W//2
    # Seven columns on each side. Round 0 contains the initial entrants.
    def xpos(depth,side):
        return 22+depth*STEP if side==0 else W-22-NW-depth*STEP
    for side in (0,1):
        for depth in range(7):
            x=xpos(depth,side)
            txt(x,155, "首轮选手" if depth==0 else LABELS[depth-1]+"胜者",20,MUTED)
    def drawnode(n,side,counter):
        if "children" not in n:
            y=TOP+counter[0]*37
            counter[0]+=1
            depth=0
            kids=[]
        else:
            kids=[drawnode(c,side,counter) for c in n["children"]]
            y=(kids[0][1]+kids[1][1])/2
            depth=n["level"]+1
        x=xpos(depth,side)
        for cx,cy in kids:
            a=cx+NW if side==0 else cx
            b=x if side==0 else x+NW
            mid=(a+b)/2
            line([(a,cy),(mid,cy),(mid,y),(b,y)])
        rect(x,y-15,NW,30,"#1d4662" if depth==0 else "#20536b",5)
        label=n["name"]
        if n.get("seed"): label=f'[{n["seed"]}] {label}'
        # Fit long names to the card using the same font metrics as the PNG.
        size=17
        while d.textlength(label,font=font(size))>NW-14 and size>11: size-=1
        if depth:
            txt(x+7,y-7,label,size)
            txt(x+7,y+10,n["score"],11,GOLD)
        else:
            txt(x+7,y,label,size)
        return x,y
    # Final child subtrees each contain 64 entrants.
    sides=[]
    for side,child in enumerate(root["children"]):
        sides.append(drawnode(child,side,[0]))
    cy=(sides[0][1]+sides[1][1])/2
    for side,(x,y) in enumerate(sides):
        a=x+NW if side==0 else x
        b=center-125 if side==0 else center+125
        mid=(a+b)/2
        line([(a,y),(mid,y),(mid,cy),(b,cy)])
    rect(center-125,cy-54,250,108,"#344d59",10)
    txt(center-112,cy-33,"冠军",19,GOLD)
    txt(center-112,cy,root["name"],21)
    txt(center-112,cy+32,root["score"],17,GOLD)
    txt(32,H-45,f"数据来源：data/raw/{tour}_matches_2026.csv  ·  单打正赛 127 场",20,MUTED)
    svg.append("</svg>")
    (OUT/f"2026法网_{title}单打.svg").write_text("".join(svg),encoding="utf-8")
    im.save(OUT/f"2026法网_{title}单打.png")
    print(title,len(rows),root["name"],root["score"])

if __name__ == "__main__":
    generate("atp","男子")
    generate("wta","女子")
