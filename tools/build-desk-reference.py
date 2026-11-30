"""Build anonymous 2D descriptors with world-space anchors from the *public* static SPZ.

Run from any directory with Python, NumPy, Pillow and Node installed:
    python tools/build-desk-reference.py
    python tools/build-desk-reference.py --holdouts path/to/scratch
The chair is intentionally absent. Camera poses in atlas and holdout files are
reference-render poses; they do not pretend to be surveyed household cameras.
"""
from __future__ import annotations
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
import struct
import subprocess
import tempfile

import numpy as np
from PIL import Image, ImageFilter


ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets/desk/room-no-chair.spz"
ATLAS = ROOT / "assets/desk/registration/desk-anchors.json"
DESCRIBE = ROOT / "tools/describe-desk-frame.mjs"
W, H = 256, 192

# Approximate candidate views in the same chair-centred Y-up frame as workspace-room.mjs.
# Provide side views aimed at the subject and inward-looking views with the desk visible.
POSES = [
    ("front", (0,1.12,.49), (0,.94,-.17)),
    ("front-left", (-.38,1.21,.54), (.02,.87,-.09)),
    ("front-right", (.38,1.21,.54), (-.03,.87,-.09)),
    ("left", (-.98,1.08,-.06), (-.04,.92,.07)),
    ("left-rear", (-.83,1.18,-.40), (-.03,.87,.30)),
    ("left-oblique", (-.75,1.21,.52), (.12,.88,-.09)),
    ("right", (.83,1.1,-.08), (-.16,.95,.13)),
    ("right-rear", (.75,1.18,-.49), (-.15,.87,.26)),
    ("right-oblique", (.72,1.21,.55), (-.21,.90,-.08)),
    ("right-low", (.69,.96,-.18), (-.12,.86,.24)),
    ("left-low", (-.87,.99,-.23), (-.03,.86,.20)),
    ("desk", (0,1.19,-.47), (-.15,.88,.49)),
    ("desk-high", (-.12,1.43,-.51), (-.22,.85,.36)),
    ("desk-left", (-.50,1.28,-.50), (-.12,.86,.50)),
    ("desk-right", (.49,1.29,-.51), (-.24,.86,.48)),
]


def read_static_scan(source):
    packed = source.read_bytes()
    data = gzip.decompress(packed)
    magic, version, count, degree, fraction, flags, reserved = struct.unpack_from("<IIIBBBB",data)
    if magic != 0x5053474e or version != 3 or flags != 0 or reserved != 0:
        raise ValueError("Expected the public RUB SPZ v3 room scan")
    def array(offset, ncol):
        return np.frombuffer(data, np.uint8, count=count*ncol, offset=16+offset*count).reshape(count,ncol)
    b = array(0,9).reshape(count,3,3).astype(np.int32)
    fixed = b[:,:,0] | (b[:,:,1] << 8) | (b[:,:,2] << 16)
    positions = ((fixed ^ 0x800000)-0x800000) / (1 << fraction)
    angle, scale = 2.1421338066, .87
    c, s = math.cos(angle), math.sin(angle)
    world_rotation = np.array([[c,0,s],[0,1,0],[-s,0,c]])
    positions = scale*(positions @ world_rotation.T)
    opacity = array(9,1).ravel().astype(np.float32)/255
    # SPZ quantises DC spherical harmonics with scale .15.
    rgb = .5 + ((array(10,3).astype(np.float32)/255 - .5) / .15) * .28209479177387814
    gray = 255*np.clip(rgb,0,1) @ [0.299,0.587,0.114]
    sigma = np.exp(array(13,3).astype(np.float32)/16-10)*scale
    # Niantic SPZ v3 stores the three smaller quaternion components (x, y, z, w).
    code = np.frombuffer(data, dtype="<u4", count=count, offset=16+16*count)
    largest = code>>30
    quat = np.zeros((count,4))
    for j in range(4):
        take = largest != j
        shift = ((2-j)+(largest[take]<j).astype(int))*10
        ten = (code[take] >> shift.astype(np.uint32)) & 0x3ff
        quat[take,j] = ((ten&511)/511)*math.sqrt(.5)*np.where(ten&512,-1,1)
    quat[np.arange(count),largest] = np.sqrt(np.maximum(0,1-(quat*quat).sum(axis=1)))
    x,y,z,w=quat.T
    basis=np.array([[1-2*y*y-2*z*z,2*x*y-2*z*w,2*x*z+2*y*w],
                    [2*x*y+2*z*w,1-2*x*x-2*z*z,2*y*z-2*x*w],
                    [2*x*z-2*y*w,2*y*z+2*x*w,1-2*x*x-2*y*y]]).transpose(2,0,1)
    axes=(world_rotation@basis)*sigma[:,None,:]
    covariance=(axes@axes.transpose(0,2,1)).astype(np.float32)
    keep=opacity>.025
    return positions[keep], opacity[keep], gray[keep], covariance[keep], hashlib.sha256(packed).hexdigest()


def camera(centre,target,fov,width=W,height=H):
    eye = np.asarray(centre,float)
    forward = np.asarray(target,float)-eye
    forward /= np.linalg.norm(forward)
    right = np.cross(forward,[0,1,0])
    right /= np.linalg.norm(right)
    down = np.cross(forward,right)
    rotation = np.stack([right,down,forward])
    focal = width * .5 / math.tan(math.radians(fov)/2)
    return rotation, eye, np.array([focal,focal,(width-1)/2,(height-1)/2])


def render(cloud, centre, target, fov, width=W, height=H):
    xyz, opacity, luminance, covariance, _ = cloud
    rotation, eye, intrinsic = camera(centre,target,fov,width,height)
    fx,fy,cx,cy = intrinsic
    q = (xyz-eye) @ rotation.T
    z=q[:,2]; safe_z=np.maximum(z,.09)
    u=fx*q[:,0]/safe_z+cx; v=fy*q[:,1]/safe_z+cy
    mask=(z>.10)
    z,u,v,alpha,gray,cov=(a[mask] for a in (z,u,v,opacity,luminance,covariance))
    eu=(rotation[0]-np.outer((u-cx)/fx,rotation[2]))*(fx/z)[:,None]
    ev=(rotation[1]-np.outer((v-cy)/fy,rotation[2]))*(fy/z)[:,None]
    cu=np.einsum("ij,ijk->ik",eu,cov)
    cv=np.einsum("ij,ijk->ik",ev,cov)
    a=(cu*eu).sum(1)+.30; b=(cu*ev).sum(1); c=(cv*ev).sum(1)+.30
    det=np.maximum(.01,a*c-b*b)
    inv_a=c/det; inv_b=-2*b/det; inv_c=a/det
    # Each ellipse is rasterized to its own bounds, including large splats whose
    # centres are outside the frame. A fixed square kernel would produce false corners.
    rx=np.sqrt(7*a); ry=np.sqrt(7*c)
    xmin=np.maximum(0,np.ceil(u-rx)).astype(int); ymin=np.maximum(0,np.ceil(v-ry)).astype(int)
    xmax=np.minimum(width-1,np.floor(u+rx)).astype(int); ymax=np.minimum(height-1,np.floor(v+ry)).astype(int)
    cols=np.maximum(0,xmax-xmin+1); rows=np.maximum(0,ymax-ymin+1)
    spans=cols*rows; offsets=np.r_[0,np.cumsum(spans)]
    ids=[]; depths=[]; weights=[]; tones=[]
    first=0
    while first<len(z):
        last=min(len(z),max(first+1,np.searchsorted(offsets,offsets[first]+450_000,side="right")-1))
        which=np.repeat(np.arange(first,last),spans[first:last])
        step=np.arange(offsets[first],offsets[last])-offsets[which]
        x=xmin[which]+step%cols[which]; y=ymin[which]+step//cols[which]
        du=x-u[which]; dv=y-v[which]
        r2=inv_a[which]*du*du+inv_b[which]*du*dv+inv_c[which]*dv*dv
        ok=r2<=7.0
        keep=which[ok]
        ids.append((y[ok]*width+x[ok]).astype(np.int32))
        depths.append(z[keep].astype(np.float32))
        weights.append((alpha[keep]*np.exp(-.5*r2[ok])).astype(np.float32))
        tones.append(gray[keep].astype(np.float32))
        first=last
    index,depth,weight,tone=map(np.concatenate,(ids,depths,weights,tones))
    order=np.lexsort((depth,index))
    index,depth,weight,tone=(x[order] for x in (index,depth,weight,tone))
    starts=np.flatnonzero(np.r_[True,index[1:]!=index[:-1]])
    lengths=np.diff(np.r_[starts,index.size])
    cumulative=np.r_[0.,np.cumsum(np.log1p(-np.minimum(weight,.995)),dtype=np.float64)]
    transmission=np.exp(np.clip(cumulative[:-1]-np.repeat(cumulative[starts],lengths),-40,0))
    contribution=weight*transmission
    mass=np.bincount(index,contribution,minlength=width*height)
    level=np.bincount(index,contribution*tone,minlength=width*height)
    gray=np.clip(level+40*(1-mass),0,255).round().astype(np.uint8)
    # Opacity median along the actual surface ray. Ignore translucent scan fringes.
    passed=(1-transmission+contribution)>=mass[index]*.5
    zmap=np.full(width*height,np.inf,dtype=np.float32)
    np.minimum.at(zmap,index[passed],depth[passed])
    zmap[(mass<.56)|~np.isfinite(zmap)]=np.nan
    return gray.reshape(height,width),zmap.reshape(height,width),rotation,eye,intrinsic


def anchors(gray,zmap,rotation,eye,intrinsic,work):
    raw=work/"training.gray"
    raw.write_bytes(gray.tobytes())
    neighbors=np.lib.stride_tricks.sliding_window_view(np.pad(zmap,((2,2),(2,2)),constant_values=np.nan),(5,5))
    consistent=np.sum(abs(neighbors-zmap[:,:,None,None])<(.027+.014*zmap[:,:,None,None]),axis=(2,3))
    mask=(consistent>=9)
    maskfile=work/"training.mask"
    maskfile.write_bytes((mask.astype(np.uint8)*255).tobytes())
    run=subprocess.run(["node",str(DESCRIBE),str(raw),str(W),str(H),str(maskfile)],
                        check=True,stdout=subprocess.PIPE,text=True)
    points=[]
    fx,fy,cx,cy=intrinsic
    for item in json.loads(run.stdout):
        x,y=int(item["x"]),int(item["y"])
        if not (8<=x<W-8 and 8<=y<H-8):
            continue
        z=float(zmap[y,x])
        if not mask[y,x]:
            continue
        v=eye+rotation.T@[z*(x-cx)/fx,z*(y-cy)/fy,z]
        points.append([x,y,*np.round(v,5).tolist(),*item["d"]])
        if len(points)>=160:
            break
    return points


def view_metadata(name,centre,rotation,intrinsic):
    extrinsic=np.column_stack((rotation,-rotation@centre))
    return {"id":name,"cameraCenter":np.round(centre,6).tolist(),
            "worldToCamera":np.round(extrinsic,7).tolist(),
            "intrinsics":np.round(intrinsic,5).tolist()}


def aspect_holdouts(cloud, dest):
    """Novel camera renders for phone portrait and wide laptop acquisition."""
    rows=[]
    for name,eye,aim in (p for p in POSES if p[0] in {"left","desk-right","desk","front"}):
        for w,h,hfov in ((256,144,71),(144,256,41)):
            moved=np.asarray(eye)+[-.037,.014,.023]
            look=np.asarray(aim)+[.016,.008,-.005]
            gray,_,rot,centre,k=render(cloud,moved,look,hfov,w,h)
            frame=Image.fromarray(gray).filter(ImageFilter.GaussianBlur(.45))
            gray=np.clip(np.asarray(frame,dtype=float)*.94+9,0,255).astype(np.uint8)
            label=f"{name}-{w}x{h}"
            filename=label+".gray"
            (dest/filename).write_bytes(gray.tobytes())
            rows.append(dict(view_metadata(label,centre,rot,k),width=w,height=h,file=filename))
    (dest/"aspect-holdouts.json").write_text(json.dumps(rows,indent=2),encoding="utf-8")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--holdouts",type=Path)
    args=parser.parse_args()
    cloud=read_static_scan(SOURCE)
    atlas={"version":1,"width":W,"height":H,"scanSha256":cloud[-1],"views":[]}
    tests=[]
    with tempfile.TemporaryDirectory() as temp:
        work=Path(temp)
        for name,eye,look in POSES:
            gray,zmap,rot,centre,k=render(cloud,eye,look,68)
            points=anchors(gray,zmap,rot,centre,k,work)
            if len(points)>=16:
                atlas["views"].append(dict(view_metadata(name,centre,rot,k),points=points))
            if args.holdouts:
                dest=args.holdouts
                dest.mkdir(parents=True,exist_ok=True)
                (dest/(name+"-source.gray")).write_bytes(gray.tobytes())
                # This second camera position was not included in reference generation.
                moved=np.asarray(eye)+[.041,.021,-.027]
                aim=np.asarray(look)+[-.015,.008,.022]
                other,_,rot2,e2,k2=render(cloud,moved,aim,70)
                other=np.asarray(Image.fromarray(other).filter(ImageFilter.GaussianBlur(.48)))
                other=np.clip(other.astype(float)*.87+15,0,255).astype(np.uint8)
                filename=name+"-holdout.gray"
                (dest/filename).write_bytes(other.tobytes())
                tests.append(dict(view_metadata(name,e2,rot2,k2),file=filename,sourceFile=name+"-source.gray"))
    if not atlas["views"]:
        raise ValueError("No usable desk references")
    ATLAS.parent.mkdir(parents=True,exist_ok=True)
    ATLAS.write_text(json.dumps(atlas,ensure_ascii=True,separators=(",",":"))+"\n",encoding="utf-8")
    if args.holdouts:
        (args.holdouts/"holdouts.json").write_text(json.dumps({"width":W,"height":H,"views":tests},indent=2),encoding="utf-8")
        aspect_holdouts(cloud,args.holdouts)
    print(json.dumps({"source":cloud[-1],"views":{v["id"]:len(v["points"]) for v in atlas["views"]},
                      "bytes":ATLAS.stat().st_size}))


if __name__=="__main__":
    main()
