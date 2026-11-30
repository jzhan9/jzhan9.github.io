/** One startle per approach; freezing the game also freezes the reaction clock. */
export class SakuraReaction {
    constructor({duration=1.1,noticeDistance=5,calmDistance=7}={}) {
        this.duration=duration;this.noticeDistance=noticeDistance;this.calmDistance=calmDistance;
        this.reset();
    }
    reset(){this.remaining=0;this.alerted=false;this.startled=false;}
    update({deltaTime=0,distance=Infinity,enabled=false}={}){
        if(!enabled)return {startled:this.startled,alerted:this.alerted,allowFlee:false};
        if(!Number.isFinite(distance)||distance>this.calmDistance){this.reset();return {startled:false,alerted:false,allowFlee:true};}
        if(!this.alerted&&distance<=this.noticeDistance){this.alerted=true;this.remaining=this.duration;}
        this.startled=this.remaining>0;
        if(this.startled)this.remaining=Math.max(0,this.remaining-Math.max(0,Math.min(.1,deltaTime||0)));
        return {startled:this.startled,alerted:this.alerted,allowFlee:!this.startled};
    }
    diagnostics(){return {startled:this.startled,alerted:this.alerted,remaining:+this.remaining.toFixed(3),duration:this.duration};}
}
