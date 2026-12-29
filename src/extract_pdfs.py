import fitz, glob, os, json
meta={}
for f in sorted(glob.glob("papers/*.pdf")):
    d=fitz.open(f); t="".join(p.get_text() for p in d)
    i=os.path.basename(f)[:-4]
    open(f"extracted/{i}.txt","w",encoding="utf-8").write(t)
    meta[i]=d.metadata
    print("=====",i,len(d),"pages",len(t))
    print(t[:1500].replace("\n"," | "))
json.dump(meta,open("extracted/pdf_metadata.json","w"),indent=1)
