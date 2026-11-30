// Render-only adaptation. It never changes game time, input, physics or saved
// settings. Frames from menus, background tabs and loading are not performance
// evidence. Keep tiers discrete so SDK budgets/canvas sizes do not thrash.
export const ADAPTIVE_RENDER_TIERS=Object.freeze([
    {renderScale:1,detailScale:1},
    {renderScale:.9,detailScale:.85},
    {renderScale:.8,detailScale:.72},
    {renderScale:.7,detailScale:.6},
    {renderScale:.6,detailScale:.5}
].map(tier=>Object.freeze(tier)));

const target=value=>typeof value==='number'&&Number.isFinite(value)
    ?Math.max(30,Math.min(60,value)):60;
const seconds=(value,fallback,min)=>typeof value==='number'&&Number.isFinite(value)
    ?Math.max(min,value):fallback;

export class AdaptiveRenderBudget {
    constructor({targetFps=60,warmupSeconds=3,downshiftSeconds=1.25,
        recoverySeconds=12,cooldownSeconds=2}={}) {
        this.warmupSeconds=seconds(warmupSeconds,3,0);
        this.downshiftSeconds=seconds(downshiftSeconds,1.25,.5);
        this.recoverySeconds=seconds(recoverySeconds,12,5);
        this.cooldownSeconds=seconds(cooldownSeconds,2,1);
        this.reset({targetFps});
    }

    reset({tier=0,targetFps=this.targetFps}={}) {
        this.tier=Number.isFinite(tier)?Math.max(0,Math.min(ADAPTIVE_RENDER_TIERS.length-1,Math.round(tier))):0;
        this.targetFps=target(targetFps);
        this._clearEvidence();this._warmup=this.warmupSeconds;this._cooldown=0;
        this.reason='warming';return this.snapshot;
    }

    _clearEvidence() {
        this._averageMs=null;this._workAverageMs=null;
        this._overload=0;this._headroom=0;this._acceptedFrames=0;
    }

    get snapshot() {
        return {tier:this.tier,...ADAPTIVE_RENDER_TIERS[this.tier],targetFps:this.targetFps,
            reason:this.reason,averageFrameMs:this._averageMs===null?null:+this._averageMs.toFixed(2),
            averageWorkMs:this._workAverageMs===null?null:+this._workAverageMs.toFixed(2),
            acceptedFrames:this._acceptedFrames};
    }

    /** frameMs is the observed interval of completed renders, not just JS time.
     * Optional workMs should be a real asynchronous GPU/work measurement. It
     * allows safe recovery when an FPS cap hides spare rendering headroom.
     */
    update(frameMs,{active=true,loading=false,hidden=false,focused=true,
        targetFps=this.targetFps,workMs}={}) {
        let changed=false;
        const nextTarget=target(targetFps);
        if(nextTarget!==this.targetFps) {
            this.targetFps=nextTarget;this._clearEvidence();this._warmup=this.warmupSeconds;
        }
        if(!active||loading||hidden||!focused) {
            this._clearEvidence();this._warmup=this.warmupSeconds;
            this.reason='suspended';return {...this.snapshot,changed};
        }
        // A 1 FPS background throttle or one-off loading/debugger stall is not
        // a reason to make the active game progressively blurrier.
        if(typeof frameMs!=='number'||!Number.isFinite(frameMs)||frameMs<=0||frameMs>150) {
            this._clearEvidence();this.reason='outlier';return {...this.snapshot,changed};
        }
        const dt=frameMs/1000,alpha=1-Math.exp(-dt/.5);
        this._averageMs=this._averageMs===null?frameMs:this._averageMs+alpha*(frameMs-this._averageMs);
        const validWork=typeof workMs==='number'&&Number.isFinite(workMs)&&workMs>0&&workMs<=150;
        if(validWork)this._workAverageMs=this._workAverageMs===null?workMs:
            this._workAverageMs+alpha*(workMs-this._workAverageMs);
        this._acceptedFrames++;
        this._cooldown=Math.max(0,this._cooldown-dt);
        if(this._warmup>0) {
            this._warmup=Math.max(0,this._warmup-dt);
            this._overload=this._headroom=0;this.reason='warming';
            return {...this.snapshot,changed};
        }
        const budget=1000/this.targetFps;
        const overloaded=this._averageMs>budget*1.15;
        // A capped average can hide uneven frame delivery while the GPU uses
        // almost the entire deadline. Leave a little GPU slack in that case.
        // Require current work too, so a brief spike's EMA tail cannot trigger
        // a delayed reduction once rendering has already become inexpensive.
        const gpuSaturated=validWork&&this._workAverageMs>budget*.94&&
            workMs>budget*.90&&this._averageMs>budget*.90;
        // With no GPU measurement, only genuinely faster completed frames
        // prove headroom. At a 60 FPS cap, 16.7ms alone proves no such thing.
        const hasHeadroom=validWork
            ?this._averageMs<=budget*1.05&&this._workAverageMs<budget*.72
            :this._averageMs<budget*.84;
        // Do not let the smoothing tail of a brief stall keep accumulating
        // overload after completed frames have already returned to target.
        const sustainedFrameOverload=overloaded&&frameMs>budget*1.10;
        const sustainedOverload=sustainedFrameOverload||gpuSaturated;
        this._overload=sustainedOverload?this._overload+dt:Math.max(0,this._overload-dt*2);
        this._headroom=hasHeadroom?this._headroom+dt:0;
        if(this._cooldown>0) {this.reason='settling';return {...this.snapshot,changed};}
        if(this._overload>=this.downshiftSeconds&&this._acceptedFrames>=18&&this.tier<ADAPTIVE_RENDER_TIERS.length-1) {
            const steps=sustainedFrameOverload&&this._averageMs>budget*1.8?2:1;
            this.tier=Math.min(ADAPTIVE_RENDER_TIERS.length-1,this.tier+steps);
            this._cooldown=this.cooldownSeconds;this._overload=this._headroom=0;
            this.reason='reducing render workload';changed=true;
        } else if(this._headroom>=this.recoverySeconds&&this.tier>0) {
            this.tier--;this._cooldown=this.cooldownSeconds;
            this._overload=this._headroom=0;this.reason='restoring detail';changed=true;
        } else this.reason=overloaded||gpuSaturated?'measuring overload':hasHeadroom?'measuring headroom':'stable';
        return {...this.snapshot,changed};
    }
}
